import { describe, expect, it } from "vitest";
import { HDL_SOLUTIONS, describeWithSolutions } from "../testSolutions";
import { makeLibrary } from "./library";
import { parseChip } from "./parser";
import { Machine } from "./simulate";
import { TEST_CHIPS } from "./testChips";
import { HdlError, getBuiltin, registerBuiltin, type BuiltinChip } from "./types";

// Expected values in this file come from hand-written tables and plain integer arithmetic, never
// from the engine's own helpers.

const library = makeLibrary({ learner: TEST_CHIPS });
function chip(name: string): Machine {
  const built = Machine.build(TEST_CHIPS[name], library);
  expect(built.diagnostics.filter(d => d.severity === "error")).toEqual([]);
  return built.machine!;
}
/** A maintainer circuit that solves an exercise: only inside describeWithSolutions. */
function solution(name: string): Machine {
  const built = Machine.build(HDL_SOLUTIONS.FIXTURE_LIBRARY[name], makeLibrary({ learner: HDL_SOLUTIONS.FIXTURE_LIBRARY }));
  expect(built.diagnostics.filter(d => d.severity === "error")).toEqual([]);
  return built.machine!;
}
function inline(source: string, learner: Record<string, string> = {}): Machine {
  const built = Machine.build(source, makeLibrary({ learner }));
  expect(built.diagnostics.filter(d => d.severity === "error")).toEqual([]);
  return built.machine!;
}

describe("combinational test circuits against hand-written truth tables", () => {
  it("Imply: all four rows", () => {
    const m = chip("Imply");
    for (const [a, b, out] of [[0, 0, 1], [0, 1, 1], [1, 0, 0], [1, 1, 1]]) {
      m.set("a", a); m.set("b", b); m.eval();
      expect(m.get("out"), `Imply(${a},${b})`).toBe(out);
    }
  });

  it("Guard: out is a while en is 0, and a with b while en is 1 (all eight rows)", () => {
    const m = chip("Guard");
    const rows: [number, number, number, number][] = [
      [0, 0, 0, 0], [0, 1, 0, 0], [1, 0, 0, 1], [1, 1, 0, 1],
      [0, 0, 1, 0], [0, 1, 1, 0], [1, 0, 1, 0], [1, 1, 1, 1],
    ];
    for (const [a, b, en, out] of rows) {
      m.set("a", a); m.set("b", b); m.set("en", en); m.eval();
      expect(m.get("out"), `Guard(${a},${b},${en})`).toBe(out);
    }
  });

  it("Order and TakeBit compare and subtract single bits", () => {
    const order = chip("Order");
    for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) {
      order.set("a", a); order.set("b", b); order.eval();
      expect([order.get("over"), order.get("under")], `Order(${a},${b})`).toEqual([a > b ? 1 : 0, a < b ? 1 : 0]);
    }
    const column = chip("TakeBit");
    for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) for (let c = 0; c < 2; c++) {
      column.set("a", a); column.set("b", b); column.set("c", c); column.eval();
      const left = a - b - c;
      expect([column.get("diff"), column.get("borrow")], `TakeBit(${a},${b},${c})`).toEqual([(left + 2) % 2, left < 0 ? 1 : 0]);
    }
  });

  it("Sub4 is correct for all 512 inputs", () => {
    const m = chip("Sub4");
    for (let a = 0; a < 16; a++) for (let b = 0; b < 16; b++) for (let bin = 0; bin < 2; bin++) {
      m.set("a", a); m.set("b", b); m.set("bin", bin); m.eval();
      const left = a - b - bin;
      expect([m.get("out"), m.get("bout")], `Sub4(${a},${b},${bin})`).toEqual([(left + 32) % 16, left < 0 ? 1 : 0]);
    }
  });
});

describeWithSolutions("combinational solutions against hand-written truth tables", () => {
  const chip = solution;
  const table2 = (name: string, expected: [number, number, number][]) => {
    it(`${name}: all four rows`, () => {
      const m = chip(name);
      for (const [a, b, out] of expected) {
        m.set("a", a); m.set("b", b); m.eval();
        expect(m.get("out"), `${name}(${a},${b})`).toBe(out);
      }
    });
  };
  table2("And", [[0, 0, 0], [0, 1, 0], [1, 0, 0], [1, 1, 1]]);
  table2("Or", [[0, 0, 0], [0, 1, 1], [1, 0, 1], [1, 1, 1]]);
  table2("Xor", [[0, 0, 0], [0, 1, 1], [1, 0, 1], [1, 1, 0]]);

  it("Not: both rows", () => {
    const m = chip("Not");
    m.set("in", 0); m.eval();
    expect(m.get("out")).toBe(1);
    m.set("in", 1); m.eval();
    expect(m.get("out")).toBe(0);
  });

  it("Mux: out is a when sel is 0 and b when sel is 1 (all eight rows)", () => {
    const m = chip("Mux");
    const rows: [number, number, number, number][] = [
      [0, 0, 0, 0], [0, 1, 0, 0], [1, 0, 0, 1], [1, 1, 0, 1],
      [0, 0, 1, 0], [0, 1, 1, 1], [1, 0, 1, 0], [1, 1, 1, 1],
    ];
    for (const [a, b, sel, out] of rows) {
      m.set("a", a); m.set("b", b); m.set("sel", sel); m.eval();
      expect(m.get("out"), `Mux(${a},${b},${sel})`).toBe(out);
    }
  });

  it("DMux: in goes to a when sel is 0 and to b when sel is 1", () => {
    const m = chip("DMux");
    const rows: [number, number, number, number][] = [[0, 0, 0, 0], [1, 0, 1, 0], [0, 1, 0, 0], [1, 1, 0, 1]];
    for (const [input, sel, a, b] of rows) {
      m.set("in", input); m.set("sel", sel); m.eval();
      expect([m.get("a"), m.get("b")], `DMux(${input},${sel})`).toEqual([a, b]);
    }
  });

  it("HalfAdder and FullAdder match the sum of the bits", () => {
    const half = chip("HalfAdder");
    for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) {
      half.set("a", a); half.set("b", b); half.eval();
      expect([half.get("sum"), half.get("carry")]).toEqual([(a + b) % 2, a + b >= 2 ? 1 : 0]);
    }
    const full = chip("FullAdder");
    for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) for (let c = 0; c < 2; c++) {
      full.set("a", a); full.set("b", b); full.set("c", c); full.eval();
      expect([full.get("sum"), full.get("carry")], `FullAdder(${a},${b},${c})`).toEqual([(a + b + c) % 2, a + b + c >= 2 ? 1 : 0]);
    }
  });

  it("Add4 is correct for all 512 inputs", () => {
    const m = chip("Add4");
    for (let a = 0; a < 16; a++) for (let b = 0; b < 16; b++) for (let cin = 0; cin < 2; cin++) {
      m.set("a", a); m.set("b", b); m.set("cin", cin); m.eval();
      const total = a + b + cin;
      expect([m.get("out"), m.get("cout")], `Add4(${a},${b},${cin})`).toEqual([total % 16, total >= 16 ? 1 : 0]);
    }
  });
});

describe("clock semantics (two-phase, authoritative)", () => {
  it("a DFF shows its input one cycle later: out after a step equals the input set before it", () => {
    const m = inline("CHIP Delay { IN in; OUT out; PARTS: DFF(in=in, out=out); }");
    expect(m.get("out")).toBe(0); // state starts at 0
    const history: number[] = [];
    for (const x of [1, 0, 1, 1, 0, 0]) { m.set("in", x); m.step(); history.push(m.get("out")); }
    expect(history).toEqual([1, 0, 1, 1, 0, 0]);
  });

  it("the output does not follow a change of the input until a full cycle has passed", () => {
    const m = inline("CHIP Delay { IN in; OUT out; PARTS: DFF(in=in, out=out); }");
    m.set("in", 1); m.eval();
    expect(m.get("out")).toBe(0);
    m.tick();
    expect(m.get("out")).toBe(0); // tick without tock shows the old value
    m.tock();
    expect(m.get("out")).toBe(1);
  });

  it("an input changed between tick and tock does not change what was sampled", () => {
    const m = chip("Sticky");
    m.set("set", 1);
    m.tick();
    m.set("set", 0); m.set("clear", 1); // too late for this edge
    m.tock();
    expect(m.get("out")).toBe(1);
    m.step(); // the next edge samples clear = 1
    expect(m.get("out")).toBe(0);
  });

  it("tick settles first: inputs set since the last eval are sampled as settled values", () => {
    const m = chip("Sticky");
    m.set("set", 1); // no eval call
    m.tick(); m.tock();
    expect(m.get("out")).toBe(1);
  });

  it("a second tick without a tock samples again", () => {
    const m = chip("Sticky");
    m.set("set", 1);
    m.tick();
    m.set("set", 0);
    m.tick();
    m.tock();
    expect(m.get("out")).toBe(0);
    expect(m.cycle).toBe(1);
  });

  it("a tock without a tick changes nothing and does not count as a cycle", () => {
    const m = chip("Toggle");
    m.tock();
    expect(m.get("out")).toBe(0);
    expect(m.cycle).toBe(0);
  });

  it("counts completed cycles and reports the clock phase", () => {
    const m = chip("Toggle");
    expect([m.cycle, m.phase]).toEqual([0, "low"]);
    m.tick();
    expect([m.cycle, m.phase]).toEqual([0, "high"]);
    m.tock();
    expect([m.cycle, m.phase]).toEqual([1, "low"]);
    m.step(); m.step();
    expect(m.cycle).toBe(3);
  });

  it("a toggler flips every cycle", () => {
    const m = chip("Toggle");
    const seen: number[] = [m.get("out")];
    for (let i = 0; i < 5; i++) { m.step(); seen.push(m.get("out")); }
    expect(seen).toEqual([0, 1, 0, 1, 0, 1]);
  });

  it("Sticky keeps its value until clear, and clear wins over set", () => {
    const m = chip("Sticky");
    const script: [number, number, number][] = [ // set, clear, expected out after the cycle
      [0, 0, 0], [1, 0, 1], [0, 0, 1], [0, 0, 1], [0, 1, 0], [0, 0, 0], [1, 1, 0], [1, 0, 1],
    ];
    for (const [set, clear, out] of script) {
      m.set("set", set); m.set("clear", clear); m.step();
      expect(m.get("out"), `set=${set} clear=${clear}`).toBe(out);
    }
  });

  it("Delay4 shows a 4-bit value one cycle later", () => {
    const m = chip("Delay4");
    m.set("in", 0b1010); m.step();
    expect(m.get("out")).toBe(0b1010);
    m.set("in", 0b0101);
    expect(m.get("out")).toBe(0b1010);
    m.step();
    expect(m.get("out")).toBe(0b0101);
  });

  it("a 4-bit down counter counts 0, 15, 14 ... and wraps, and restart sends it to 0 on the next cycle", () => {
    const m = chip("Down4");
    expect(m.get("out")).toBe(0);
    for (let k = 1; k <= 20; k++) { m.step(); expect(m.get("out"), `after ${k} steps`).toBe((32 - k) % 16); }
    // out is 12 now; restart=1 for one cycle clears it.
    m.set("restart", 1); m.step();
    expect(m.get("out")).toBe(0);
    m.set("restart", 0); m.step(); m.step(); m.step();
    expect(m.get("out")).toBe(13);
  });

  it("a counter shows the old count between tick and tock, and the new one after", () => {
    const m = chip("Down4");
    m.step(); m.step(); // 14
    m.tick();
    expect(m.get("out")).toBe(14);
    m.tock();
    expect(m.get("out")).toBe(13);
  });

  it("a shift register moves each bit one stage per cycle (hand-derived sequence)", () => {
    const m = chip("ShiftRegister4");
    const outputs: number[] = [];
    for (const x of [1, 0, 1, 1, 0, 0, 0, 0]) { m.set("in", x); m.step(); outputs.push(m.get("out")); }
    // out[0] is the newest bit. After 1,0,1,1: out = 1011 read as bit3..bit0 = 0b1011 would put the oldest
    // bit at the top: newest 1 -> bit 0, then 1 -> bit 1, 0 -> bit 2, 1 -> bit 3.
    expect(outputs).toEqual([
      0b0001, // 1
      0b0010, // 0 enters, the 1 moves up
      0b0101, // 1 enters
      0b1011, // 1 enters
      0b0110, // 0 enters, the oldest 1 falls off the top
      0b1100,
      0b1000,
      0b0000,
    ]);
  });

  it("eval does not change state, and reading a pin settles pending input changes", () => {
    const m = chip("Sticky");
    m.set("set", 1);
    m.eval(); m.eval(); m.eval();
    expect(m.get("out")).toBe(0);
    expect(m.cycle).toBe(0);
    const comb = chip("Guard");
    comb.set("a", 1); comb.set("b", 0); comb.set("en", 0);
    expect(comb.get("out")).toBe(1); // no explicit eval
  });

  it("reset returns to power-up: inputs 0, state 0, cycle 0, clock low", () => {
    const m = chip("Down4");
    m.set("restart", 1);
    for (let i = 0; i < 5; i++) m.step();
    m.set("restart", 0);
    for (let i = 0; i < 7; i++) m.step();
    expect(m.get("out")).toBe(16 - 7);
    m.tick();
    m.reset();
    expect([m.get("out"), m.get("restart"), m.cycle, m.phase]).toEqual([0, 0, 0, "low"]);
    m.step();
    expect(m.get("out")).toBe(15);
  });

  it("a chip with no clocked part reports clocked = false, a chip with a DFF anywhere inside reports true", () => {
    expect(chip("Sub4").clocked).toBe(false);
    expect(chip("Down4").clocked).toBe(true); // the DFFs are inside Delay4
    expect(inline("CHIP R { IN in[16], load; OUT out[16]; PARTS: Register(in=in, load=load, out=out); }").clocked).toBe(true);
  });

  it("combinational outputs follow input changes made after the last tock, state outputs do not", () => {
    const m = inline("CHIP Mix { IN in; OUT out, now; PARTS: DFF(in=in, out=out); Not(in=in, out=now); }");
    m.set("in", 1); m.step();
    expect([m.get("out"), m.get("now")]).toEqual([1, 0]);
    m.set("in", 0); m.eval();
    expect([m.get("out"), m.get("now")]).toEqual([1, 1]); // now followed in at once, out waits for the clock
  });
});

describeWithSolutions("sequential solutions follow hand-derived sequences", () => {
  const chip = solution;

  it("Bit keeps its value while load is 0 and takes in when load is 1", () => {
    const m = chip("Bit");
    const script: [number, number, number][] = [ // in, load, expected out after the cycle
      [1, 0, 0], [1, 1, 1], [0, 0, 1], [0, 0, 1], [0, 1, 0], [1, 0, 0], [1, 1, 1],
    ];
    for (const [input, load, out] of script) {
      m.set("in", input); m.set("load", load); m.step();
      expect(m.get("out"), `in=${input} load=${load}`).toBe(out);
    }
  });

  it("Register4 loads a 4-bit value and holds it", () => {
    const m = chip("Register4");
    m.set("in", 0b1010); m.set("load", 1); m.step();
    expect(m.get("out")).toBe(0b1010);
    m.set("in", 0b0101); m.set("load", 0); m.step(); m.step();
    expect(m.get("out")).toBe(0b1010);
    m.set("load", 1); m.step();
    expect(m.get("out")).toBe(0b0101);
  });

  it("a 4-bit counter counts 0..15 and wraps, and reset sends it to 0 on the next cycle", () => {
    const m = chip("Counter4");
    expect(m.clocked).toBe(true); // DFFs live three chips down
    expect(m.get("out")).toBe(0);
    for (let k = 1; k <= 20; k++) { m.step(); expect(m.get("out"), `after ${k} steps`).toBe(k % 16); }
    // out is 4 now; reset=1 for one cycle clears it.
    m.set("reset", 1); m.step();
    expect(m.get("out")).toBe(0);
    m.set("reset", 0); m.step(); m.step(); m.step();
    expect(m.get("out")).toBe(3);
  });
});

describe("reference sequential built-ins inside learner chips", () => {
  it("Register: loads on a cycle with load = 1", () => {
    const m = inline("CHIP R { IN in[16], load; OUT out[16]; PARTS: Register(in=in, load=load, out=out); }");
    m.set("in", 0xbeef); m.set("load", 1); m.tick();
    expect(m.get("out")).toBe(0);
    m.tock();
    expect(m.get("out")).toBe(0xbeef);
    m.set("in", 0x1234); m.set("load", 0); m.step();
    expect(m.get("out")).toBe(0xbeef);
  });

  it("RAM8: write then read; out follows the address at once, writes wait for the clock", () => {
    const m = inline("CHIP M { IN in[16], load, address[3]; OUT out[16]; PARTS: RAM8(in=in, load=load, address=address, out=out); }");
    m.set("address", 3); m.set("in", 77); m.set("load", 1); m.step();
    m.set("load", 0); m.set("in", 0);
    expect(m.get("out")).toBe(77); // address 3 still selected
    m.set("address", 4); expect(m.get("out")).toBe(0);
    m.set("address", 3); expect(m.get("out")).toBe(77);
    // A write is visible only after the tock of its cycle.
    m.set("address", 5); m.set("in", 9); m.set("load", 1);
    m.tick();
    expect(m.get("out")).toBe(0);
    m.tock();
    expect(m.get("out")).toBe(9);
  });

  it("PC: reset wins over load, load wins over inc, inc counts, nothing holds", () => {
    const m = inline("CHIP P { IN in[16], load, inc, reset; OUT out[16]; PARTS: PC(in=in, load=load, inc=inc, reset=reset, out=out); }");
    const step = (input: number, load: number, inc: number, reset: number, expected: number) => {
      m.set("in", input); m.set("load", load); m.set("inc", inc); m.set("reset", reset); m.step();
      expect(m.get("out"), `in=${input} load=${load} inc=${inc} reset=${reset}`).toBe(expected);
    };
    step(0, 0, 1, 0, 1);
    step(0, 0, 1, 0, 2);
    step(0, 0, 0, 0, 2);
    step(100, 1, 1, 0, 100); // load beats inc
    step(0, 0, 1, 0, 101);
    step(500, 1, 1, 1, 0); // reset beats load and inc
    step(0, 0, 1, 0, 1);
    step(0xffff, 1, 0, 0, 0xffff);
    step(0, 0, 1, 0, 0); // wraps from 65535 to 0
  });

  it("a computer-shaped loop works: a part whose address output needs no input feeds a RAM whose output feeds the part", () => {
    // CpuLike.addr is a counter (depends on nothing), CpuLike.outM = inM + 1 (depends on inM). The
    // chip-level graph has a cycle (CpuLike -> RAM -> CpuLike); the per-pin graph does not.
    class CpuLikeInstance {
      private addr = 0;
      private pending = 0;
      eval(inputs: Record<string, number>) { return { addr: this.addr, outM: (inputs.inM + 1) & 0xffff }; }
      tick() { this.pending = (this.addr + 1) & 7; }
      tock() { this.addr = this.pending; }
      reset() { this.addr = 0; this.pending = 0; }
    }
    const cpuLike: BuiltinChip = {
      name: "CpuLike", clocked: true,
      inputs: [{ name: "inM", width: 16 }],
      outputs: [{ name: "addr", width: 3 }, { name: "outM", width: 16 }],
      comb: { addr: [], outM: ["inM"] },
      doc: { summary: "Test chip.", pins: {} },
      create: () => new CpuLikeInstance(),
    };
    registerBuiltin(cpuLike);
    const source = "CHIP Loop { IN ; OUT view[16]; PARTS: CpuLike(inM=ramOut, addr=addr, outM=ramIn); RAM8(in=ramIn, load=true, address=addr, out=ramOut); Or16(a=ramOut, b=false, out=view); }";
    const m = inline(source);
    expect(m.stats.builtins).toBe(3);
    // 16 cycles: each RAM word is incremented twice (read-modify-write once per pass over 8 addresses).
    for (let i = 0; i < 16; i++) m.step();
    const ram = m.builtin("RAM8") as unknown as { read(address: number): number };
    expect([0, 1, 2, 3, 4, 5, 6, 7].map(a => ram.read(a))).toEqual([2, 2, 2, 2, 2, 2, 2, 2]);
    // After one more cycle address 0 has been incremented a third time; view shows RAM[addr].
    m.step();
    expect(ram.read(0)).toBe(3);
    expect(m.get("view")).toBe(2); // addr is now 1, whose word is still 2
  });

  it("without the per-pin map the same loop is a combinational loop", () => {
    class Flat {
      eval(inputs: Record<string, number>) { return { addr: inputs.inM & 7, outM: inputs.inM }; }
    }
    registerBuiltin({
      name: "FlatCpu", clocked: false, inputs: [{ name: "inM", width: 16 }], outputs: [{ name: "addr", width: 3 }, { name: "outM", width: 16 }],
      doc: { summary: "Test chip with no dependency map.", pins: {} }, create: () => new Flat(),
    });
    const source = "CHIP Loop { IN ; OUT view[16]; PARTS: FlatCpu(inM=ramOut, addr=addr, outM=ramIn); RAM8(in=ramIn, load=true, address=addr, out=ramOut); Or16(a=ramOut, b=false, out=view); }";
    const built = Machine.build(source, makeLibrary({}));
    expect(built.machine).toBeUndefined();
    expect(built.diagnostics.map(d => d.code)).toEqual(["elab.comb-loop"]);
  });
});

describe("pins: validation, widths and addressing", () => {
  it("rejects a value that does not fit the pin, with the range in the message", () => {
    const m = chip("Sub4");
    expect(() => m.set("a", 16)).toThrow(HdlError);
    expect(() => m.set("a", 16)).toThrow('Input "a" is 4 bits wide, so it takes 0 to 15, but got 16.');
    expect(() => m.set("bin", 2)).toThrow('Input "bin" is 1 bit wide, so it takes 0 to 1, but got 2.');
  });

  it("rejects negative, fractional and non-numeric values", () => {
    const m = chip("Sub4");
    expect(() => m.set("a", -1)).toThrow(/toUnsigned/);
    expect(() => m.set("a", 1.5)).toThrow("needs a whole number");
    expect(() => m.set("a", NaN)).toThrow("needs a whole number");
    expect(() => m.set("a", "3" as unknown as number)).toThrow("needs a whole number");
  });

  it("rejects an unknown input with a suggestion, and points an output out as an output", () => {
    const m = chip("Sub4");
    expect(() => m.set("binn", 1)).toThrow('Did you mean "bin"');
    expect(() => m.set("out", 1)).toThrow(/is an output/);
    expect(() => m.set("zzz", 1)).toThrow("Inputs are: a, b, bin.");
  });

  it("rejects reading an unknown pin and says which pins exist", () => {
    const m = chip("Sub4");
    expect(() => m.get("nope")).toThrow(HdlError);
    expect(() => m.get("nope")).toThrow(/Pins here:/);
    expect(() => m.get("")).toThrow("A pin name is needed.");
  });

  it("round-trips a 32-bit bus as an unsigned number", () => {
    const lines = Array.from({ length: 32 }, (_, i) => `  And(a=a[${i}], b=true, out=o[${i}]);`).join("\n");
    const m = inline(`CHIP Wide32 {\n  IN a[32];\n  OUT o[32];\n  PARTS:\n${lines}\n}`);
    for (const value of [0, 1, 0x7fffffff, 0x80000000, 0xdeadbeef, 0xffffffff]) {
      m.set("a", value); m.eval();
      expect(m.get("o"), String(value)).toBe(value);
    }
    expect(() => m.set("a", 2 ** 32)).toThrow("takes 0 to 4294967295");
    expect(m.get("o[31]")).toBe(1);
    expect(m.get("o[0..7]")).toBe(0xff);
  });

  it("reads slices of a pin and internal nets of the top chip", () => {
    const m = chip("Sub4");
    m.set("a", 0b1101); m.set("b", 0b0010); m.set("bin", 1); m.eval(); // 13 - 2 - 1 = 10 = 0b1010
    expect(m.get("out")).toBe(0b1010);
    expect([m.get("out[0]"), m.get("out[1]"), m.get("out[3]")]).toEqual([0, 1, 1]);
    expect(m.get("out[1..2]")).toBe(0b01);
    expect(m.internalNets.map(n => n.name)).toEqual(["k0", "k1", "k2"]);
    // Borrows of 13 - 2 - 1 column by column, each 1 when the column is negative (hand derived):
    // 1 - 0 - bin 1 = 0, so k0 = 0; 0 - 1 - k0 0 = -1, so k1 = 1; 1 - 0 - k1 1 = 0, so k2 = 0; 1 - 0 - k2 0 = 1, so bout = 0.
    expect([m.get("k0"), m.get("k1"), m.get("k2")]).toEqual([0, 1, 0]);
    expect(m.get("bout")).toBe(0);
  });

  it("reads pins of parts by path, in several spellings", () => {
    const m = chip("Sub4");
    m.set("a", 0b0010); m.set("b", 0b0001); m.set("bin", 1); m.eval(); // column 0: 0 - 1 - 1 -> diff 0, borrow 1
    expect(m.get("Sub4/0:TakeBit/borrow")).toBe(1);
    expect(m.get("0:TakeBit/borrow")).toBe(1);
    expect(m.get("takebit#1/diff")).toBe(0);
    expect(m.get("TakeBit#2/c")).toBe(1); // the second column's borrow input is the first column's borrow
    expect(m.get("Sub4/0:TakeBit/3:Imply/out")).toBe(1); // c = 1 implies x = (0 differs from 1) = 1
    expect(() => m.get("TakeBit/diff")).toThrow(/More than one part/);
    expect(() => m.get("9:TakeBit/diff")).toThrow("has no part number 9");
    expect(() => m.get("1:Mux/out")).toThrow("Part 1 of Sub4 is a TakeBit, not a Mux.");
    expect(() => m.get("Mux/out")).toThrow(/has no part called "Mux"/);
  });

  it("builds from a parsed ChipDef as well as from text", () => {
    const parsed = parseChip(TEST_CHIPS.Imply);
    const built = Machine.build(parsed.chip!, library);
    expect(built.diagnostics).toEqual([]);
    built.machine!.set("a", 1); built.machine!.eval();
    expect(built.machine!.get("out")).toBe(0);
  });

  it("exposes pin lists as plain {name, width} objects", () => {
    const m = chip("Sub4");
    expect(m.inputs).toEqual([{ name: "a", width: 4 }, { name: "b", width: 4 }, { name: "bin", width: 1 }]);
    expect(m.outputs).toEqual([{ name: "out", width: 4 }, { name: "bout", width: 1 }]);
  });
});

describe("runtime diagnostics instead of crashes", () => {
  it("reports an out-of-range RAM address as a note and carries on", () => {
    // A 4-bit address pin on a memory that only has 8 words: addresses 8..15 do not exist.
    class SmallRam {
      private readonly words = new Uint16Array(8);
      report?: (message: string) => void;
      eval(inputs: Record<string, number>) {
        if (inputs.address >= 8) { this.report?.(`address ${inputs.address} is outside 0..7`); return { out: 0 }; }
        return { out: this.words[inputs.address] };
      }
    }
    registerBuiltin({
      name: "SmallRam", clocked: false, inputs: [{ name: "address", width: 4 }], outputs: [{ name: "out", width: 16 }], comb: { out: ["address"] },
      doc: { summary: "Test chip.", pins: {} }, create: () => new SmallRam(),
    });
    const m = inline("CHIP Bad { IN a[4]; OUT o[16]; PARTS: SmallRam(address=a, out=o); }");
    m.set("a", 12); m.eval();
    expect(m.get("o")).toBe(0);
    expect(m.notes).toHaveLength(1);
    expect(m.notes[0]).toMatchObject({ message: "address 12 is outside 0..7", cycle: 0 });
    expect(m.notes[0].path).toBe("Bad/0:SmallRam");
    const [diagnostic] = m.diagnostics();
    expect(diagnostic).toMatchObject({ severity: "warning", code: "run.note" });
    m.eval(); // the same note is not repeated
    expect(m.notes).toHaveLength(1);
  });

  it("the reference RAMs raise notes for impossible addresses given directly to an instance", () => {
    const ram = getBuiltin("RAM8")!.create();
    const notes: string[] = [];
    ram.report = message => notes.push(message);
    expect(ram.eval({ in: 0, load: 0, address: 9 })).toEqual({ out: 0 });
    ram.tick!({ in: 5, load: 1, address: 9 });
    ram.tock!();
    expect(notes).toHaveLength(2);
    expect(notes[0]).toContain("outside 0..7");
    expect(ram.eval({ in: 0, load: 0, address: 7 })).toEqual({ out: 0 }); // nothing was written anywhere
  });

  it("uses 0 and notes it when a built-in returns no number for an output", () => {
    registerBuiltin({
      name: "Silent", clocked: false, inputs: [{ name: "a", width: 1 }], outputs: [{ name: "out", width: 1 }],
      doc: { summary: "Test chip.", pins: {} }, create: () => ({ eval: () => ({}) }),
    });
    const m = inline("CHIP S { IN a; OUT o; PARTS: Silent(a=a, out=o); }");
    m.eval();
    expect(m.get("o")).toBe(0);
    expect(m.notes[0].message).toContain('returned no number for its output "out"');
  });
});

describe("determinism", () => {
  it("two machines built from the same source and driven the same way show identical traces", () => {
    let seed = 12345;
    const next = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed >>> 16; }; // test-local LCG
    const drive = (m: Machine) => {
      const local = seed;
      seed = 777;
      const log: string[] = [];
      for (let i = 0; i < 200; i++) {
        m.set("restart", next() % 8 === 0 ? 1 : 0);
        m.step();
        log.push(`${m.get("out")}|${JSON.stringify(m.trace({ maxDepth: 1 }))}`);
      }
      seed = local;
      return log;
    };
    expect(drive(chip("Down4"))).toEqual(drive(chip("Down4")));
  });

  it("building twice gives identical statistics", () => {
    expect(chip("Down4").stats).toEqual(chip("Down4").stats);
  });

  it("never reads the clock or Math.random: results do not depend on timing", () => {
    const a = chip("Down4");
    const b = chip("Down4");
    for (let i = 0; i < 40; i++) a.step();
    for (let i = 0; i < 40; i++) b.tick(), b.tock();
    expect(a.get("out")).toBe(b.get("out"));
  });
});
