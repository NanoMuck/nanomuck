import { describe, expect, it } from "vitest";
import { PcInstance, RamInstance, REFERENCE_CHIPS, WordInstance } from "./builtins";
import { describeChip } from "./describe";
import { makeLibrary } from "./library";
import { Machine } from "./simulate";
import { HdlError, builtinNames, getBuiltin, registerBuiltin, type BuiltinChip, type BuiltinInstance, type PinSpec } from "./types";

// Every expected value in this file comes from hand-written tables or plain integer arithmetic
// written here (bit arrays, modulo, comparison), never from the engine's own helpers or from
// machine/alu.ts. Random inputs come from a small generator of our own, with fixed seeds.

// ---- independent helpers ---------------------------------------------------------------------------
function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
}
const high16 = (n: number): number => n >>> 16;
const bitAt = (value: number, index: number): number => Math.floor(value / 2 ** index) % 2;
function fromBits(bits: number[]): number {
  let value = 0;
  bits.forEach((b, i) => { value += b * 2 ** i; });
  return value;
}
const lanes = (value: number): number[] => Array.from({ length: 16 }, (_, i) => bitAt(value, i));
const bitwise16 = (a: number, b: number, f: (p: number, q: number) => number): number =>
  fromBits(lanes(a).map((p, i) => f(p, bitAt(b, i))));
const EDGE16 = [0, 1, 2, 0x7fff, 0x8000, 0xffff, 0xfffe, 0x5555, 0xaaaa, 0x00ff, 0xff00];
function randomWords(seed: number, count: number): number[] {
  const next = lcg(seed);
  return Array.from({ length: count }, () => high16(next()));
}

// ---- helpers that build a machine around one built-in -----------------------------------------------
function wrapperSource(chip: BuiltinChip): string {
  const decl = (p: PinSpec): string => (p.width === 1 ? p.name : `${p.name}[${p.width}]`);
  const bindings = [...chip.inputs, ...chip.outputs].map(p => `${p.name}=${p.name}`).join(", ");
  return `CHIP Wrap { IN ${chip.inputs.map(decl).join(", ")}; OUT ${chip.outputs.map(decl).join(", ")}; PARTS: ${chip.name}(${bindings}); }`;
}
function machineOf(name: string): Machine {
  const chip = getBuiltin(name);
  if (!chip) throw new Error(`no built-in ${name}`);
  const built = Machine.build(wrapperSource(chip), makeLibrary({}));
  expect(built.diagnostics.filter(d => d.severity === "error"), name).toEqual([]);
  return built.machine!;
}
function evalWith(m: Machine, inputs: Record<string, number>): Record<string, number> {
  for (const [pin, value] of Object.entries(inputs)) m.set(pin, value);
  m.eval();
  return { ...m.readOutputs() };
}
function fmt(pin: PinSpec): string {
  return pin.width === 1 ? pin.name : `${pin.name}[${pin.width}]`;
}

// ---- the public interface of every chip (pin names and widths of the Hack platform) -------------------
const INTERFACE: Record<string, string> = {
  Nand: "a, b -> out",
  DFF: "in -> out",
  Not: "in -> out",
  And: "a, b -> out",
  Or: "a, b -> out",
  Xor: "a, b -> out",
  Mux: "a, b, sel -> out",
  DMux: "in, sel -> a, b",
  Not16: "in[16] -> out[16]",
  And16: "a[16], b[16] -> out[16]",
  Or16: "a[16], b[16] -> out[16]",
  Mux16: "a[16], b[16], sel -> out[16]",
  Or8Way: "in[8] -> out",
  Mux4Way16: "a[16], b[16], c[16], d[16], sel[2] -> out[16]",
  Mux8Way16: "a[16], b[16], c[16], d[16], e[16], f[16], g[16], h[16], sel[3] -> out[16]",
  DMux4Way: "in, sel[2] -> a, b, c, d",
  DMux8Way: "in, sel[3] -> a, b, c, d, e, f, g, h",
  HalfAdder: "a, b -> sum, carry",
  FullAdder: "a, b, c -> sum, carry",
  Add16: "a[16], b[16] -> out[16]",
  Inc16: "in[16] -> out[16]",
  ALU: "x[16], y[16], zx, nx, zy, ny, f, no -> out[16], zr, ng",
  Bit: "in, load -> out",
  Register: "in[16], load -> out[16]",
  RAM8: "in[16], load, address[3] -> out[16]",
  RAM64: "in[16], load, address[6] -> out[16]",
  RAM512: "in[16], load, address[9] -> out[16]",
  RAM4K: "in[16], load, address[12] -> out[16]",
  RAM16K: "in[16], load, address[14] -> out[16]",
  PC: "in[16], load, inc, reset -> out[16]",
};

describe("the registry: names, pins and documentation", () => {
  it("registers exactly the chips of the architecture document, no machine chips", () => {
    // (Chips registered by the tests of this very file at the end are named Test...: leave them out.)
    expect(builtinNames().filter(n => !n.startsWith("Test"))).toEqual(Object.keys(INTERFACE).sort());
    expect(REFERENCE_CHIPS).toHaveLength(Object.keys(INTERFACE).length - 2); // minus Nand and DFF
    for (const machineChip of ["CPU", "Memory", "Computer", "ROM32K", "Screen", "Keyboard"]) {
      expect(getBuiltin(machineChip), machineChip).toBeUndefined();
    }
  });

  it("every chip has the pin names and widths of the public Hack platform", () => {
    for (const [name, expected] of Object.entries(INTERFACE)) {
      const chip = getBuiltin(name)!;
      expect(`${chip.inputs.map(fmt).join(", ")} -> ${chip.outputs.map(fmt).join(", ")}`, name).toBe(expected);
    }
  });

  it("every chip documents itself and each of its pins", () => {
    for (const name of Object.keys(INTERFACE)) {
      const chip = getBuiltin(name)!;
      expect(chip.doc.summary.length, `${name} summary`).toBeGreaterThan(30);
      for (const pin of [...chip.inputs, ...chip.outputs]) {
        expect(chip.doc.pins[pin.name]?.length ?? 0, `${name}.${pin.name}`).toBeGreaterThan(3);
      }
    }
  });

  it("flags the clocked chips and gives them the right dependency maps", () => {
    const clocked = ["DFF", "Bit", "Register", "RAM8", "RAM64", "RAM512", "RAM4K", "RAM16K", "PC"];
    for (const name of Object.keys(INTERFACE)) expect(getBuiltin(name)!.clocked, name).toBe(clocked.includes(name));
    // DFF.out, Bit.out, Register.out and PC.out wait for a clock edge; a RAM's out reads only its address.
    for (const name of ["DFF", "Bit", "Register", "PC"]) expect(getBuiltin(name)!.comb, name).toEqual({ out: [] });
    for (const name of ["RAM8", "RAM64", "RAM512", "RAM4K", "RAM16K"]) expect(getBuiltin(name)!.comb, name).toEqual({ out: ["address"] });
    // A purely combinational chip says nothing: every output depends on every input.
    for (const name of Object.keys(INTERFACE).filter(n => !clocked.includes(n))) expect(getBuiltin(name)!.comb, name).toBeUndefined();
  });

  it("describeChip words the reference chips, primitives and learner chips differently", () => {
    const nand = describeChip("Nand")!;
    expect(nand).toMatchObject({ name: "Nand", kind: "primitive", clocked: false });
    expect(nand.comb).toEqual({ out: ["a", "b"] });
    const mux = describeChip("Mux")!;
    expect(mux.kind).toBe("reference");
    expect(mux.inputs.map(p => p.name)).toEqual(["a", "b", "sel"]);
    expect(mux.inputs[2].description).toMatch(/Selects/);
    expect(describeChip("DFF")!.comb).toEqual({ out: [] });
    expect(describeChip("RAM8")!.comb).toEqual({ out: ["address"] });
    expect(describeChip("NoSuchChip")).toBeUndefined();

    const library = makeLibrary({ learner: { Toy: "CHIP Toy { IN a; OUT out; PARTS: Not(in=a, out=out); }" } });
    const toy = describeChip("Toy", library)!;
    expect(toy).toMatchObject({ kind: "learner", parts: 1, clocked: false, comb: { out: ["a"] } });
    expect(toy.summary).toBe("Your chip Toy, made of 1 part.");
  });
});

// ---- one-bit chips: hand-written truth tables, every row ----------------------------------------------
describe("one-bit reference chips against hand-written truth tables", () => {
  // Each row lists the inputs in pin order, then the outputs in pin order.
  const tables: Record<string, number[][]> = {
    Nand: [[0, 0, 1], [0, 1, 1], [1, 0, 1], [1, 1, 0]],
    Not: [[0, 1], [1, 0]],
    And: [[0, 0, 0], [0, 1, 0], [1, 0, 0], [1, 1, 1]],
    Or: [[0, 0, 0], [0, 1, 1], [1, 0, 1], [1, 1, 1]],
    Xor: [[0, 0, 0], [0, 1, 1], [1, 0, 1], [1, 1, 0]],
    Mux: [[0, 0, 0, 0], [0, 1, 0, 0], [1, 0, 0, 1], [1, 1, 0, 1], [0, 0, 1, 0], [0, 1, 1, 1], [1, 0, 1, 0], [1, 1, 1, 1]],
    DMux: [[0, 0, 0, 0], [0, 1, 0, 0], [1, 0, 1, 0], [1, 1, 0, 1]],
    HalfAdder: [[0, 0, 0, 0], [0, 1, 1, 0], [1, 0, 1, 0], [1, 1, 0, 1]],
    FullAdder: [
      [0, 0, 0, 0, 0], [0, 0, 1, 1, 0], [0, 1, 0, 1, 0], [0, 1, 1, 0, 1],
      [1, 0, 0, 1, 0], [1, 0, 1, 0, 1], [1, 1, 0, 0, 1], [1, 1, 1, 1, 1],
    ],
  };
  for (const [name, rows] of Object.entries(tables)) {
    it(`${name}: all ${rows.length} rows`, () => {
      const chip = getBuiltin(name)!;
      const m = machineOf(name);
      for (const row of rows) {
        const inputs = Object.fromEntries(chip.inputs.map((p, i) => [p.name, row[i]]));
        const got = evalWith(m, inputs);
        chip.outputs.forEach((pin, o) => expect(got[pin.name], `${name}(${row.slice(0, chip.inputs.length).join(",")}).${pin.name}`).toBe(row[chip.inputs.length + o]));
      }
    });
  }

  it("the same tables hold when the chip is called directly, without a machine", () => {
    for (const [name, rows] of Object.entries(tables)) {
      const chip = getBuiltin(name)!;
      const instance = chip.create();
      for (const row of rows) {
        const inputs = Object.fromEntries(chip.inputs.map((p, i) => [p.name, row[i]]));
        const got = instance.eval(inputs);
        chip.outputs.forEach((pin, o) => expect(got[pin.name], `${name}.${pin.name}`).toBe(row[chip.inputs.length + o]));
      }
    }
  });
});

// ---- multi-way chips with up to 12 input bits: exhaustive ---------------------------------------------
describe("small multi-way chips: exhaustive", () => {
  it("Or8Way is 1 exactly when some input bit is 1 (all 256 inputs)", () => {
    const m = machineOf("Or8Way");
    for (let v = 0; v < 256; v++) {
      const anyOne = Array.from({ length: 8 }, (_, i) => bitAt(v, i)).some(b => b === 1);
      expect(evalWith(m, { in: v }).out, `in=${v}`).toBe(anyOne ? 1 : 0);
    }
  });

  for (const [name, ways] of [["DMux4Way", 4], ["DMux8Way", 8]] as const) {
    it(`${name} routes the bit to the output named by sel and leaves the rest 0 (all ${2 * ways} inputs)`, () => {
      const m = machineOf(name);
      const outs = ["a", "b", "c", "d", "e", "f", "g", "h"].slice(0, ways);
      for (let input = 0; input < 2; input++) {
        for (let sel = 0; sel < ways; sel++) {
          const got = evalWith(m, { in: input, sel });
          outs.forEach((pin, i) => expect(got[pin], `${name}(in=${input}, sel=${sel}).${pin}`).toBe(i === sel ? input : 0));
        }
      }
    });
  }

  it("sel values past the last output do not fit the pin", () => {
    expect(() => machineOf("DMux4Way").set("sel", 4)).toThrow(/takes 0 to 3/);
    expect(() => machineOf("DMux8Way").set("sel", 8)).toThrow(/takes 0 to 7/);
    expect(() => machineOf("Mux4Way16").set("sel", 4)).toThrow(/takes 0 to 3/);
    expect(() => machineOf("Mux8Way16").set("sel", 8)).toThrow(/takes 0 to 7/);
  });
});

// ---- 16-bit chips: edge values and seeded-random vectors -----------------------------------------------
describe("16-bit reference chips against independent oracles", () => {
  const pairs: [number, number][] = [];
  for (const a of EDGE16) for (const b of EDGE16) pairs.push([a, b]);
  const randoms = randomWords(0x5eed, 600);
  for (let i = 0; i + 1 < randoms.length; i += 2) pairs.push([randoms[i], randoms[i + 1]]);

  it("Not16 flips every bit (all 65,536 inputs)", () => {
    const instance = getBuiltin("Not16")!.create();
    for (let v = 0; v < 65536; v++) {
      if (instance.eval({ in: v }).out !== 65535 - v) expect(instance.eval({ in: v }).out, `Not16(${v})`).toBe(65535 - v);
    }
  });

  it("And16 and Or16 act on each bit separately (edge and 300 seeded-random pairs, bit by bit)", () => {
    const and = machineOf("And16");
    const or = machineOf("Or16");
    for (const [a, b] of pairs) {
      expect(evalWith(and, { a, b }).out, `And16(${a},${b})`).toBe(bitwise16(a, b, (p, q) => p & q));
      expect(evalWith(or, { a, b }).out, `Or16(${a},${b})`).toBe(bitwise16(a, b, (p, q) => p | q));
    }
  });

  it("Mux16 copies a for sel 0 and b for sel 1", () => {
    const m = machineOf("Mux16");
    for (const [a, b] of pairs) {
      expect(evalWith(m, { a, b, sel: 0 }).out).toBe(a);
      expect(evalWith(m, { a, b, sel: 1 }).out).toBe(b);
    }
  });

  for (const [name, ways] of [["Mux4Way16", 4], ["Mux8Way16", 8]] as const) {
    it(`${name} picks input number sel (random data, every sel)`, () => {
      const m = machineOf(name);
      const letters = ["a", "b", "c", "d", "e", "f", "g", "h"].slice(0, ways);
      const next = lcg(ways * 1000 + 7);
      for (let round = 0; round < 60; round++) {
        const data = letters.map(() => high16(next()));
        const inputs: Record<string, number> = {};
        letters.forEach((l, i) => { inputs[l] = data[i]; });
        for (let sel = 0; sel < ways; sel++) expect(evalWith(m, { ...inputs, sel }).out, `${name} sel=${sel}`).toBe(data[sel]);
      }
    });
  }

  it("Add16 is the sum modulo 65,536 (a carry out of the top is dropped)", () => {
    const m = machineOf("Add16");
    for (const [a, b] of pairs) expect(evalWith(m, { a, b }).out, `Add16(${a},${b})`).toBe((a + b) % 65536);
    expect(evalWith(m, { a: 0xffff, b: 1 }).out).toBe(0);
    expect(evalWith(m, { a: 0x8000, b: 0x8000 }).out).toBe(0);
  });

  it("Inc16 adds one and wraps 65,535 to 0 (all 65,536 inputs)", () => {
    const instance = getBuiltin("Inc16")!.create();
    for (let v = 0; v < 65536; v++) {
      const want = v === 65535 ? 0 : v + 1;
      if (instance.eval({ in: v }).out !== want) expect(instance.eval({ in: v }).out, `Inc16(${v})`).toBe(want);
    }
  });

  it("rejects values that do not fit 16 bits", () => {
    expect(() => machineOf("Add16").set("a", 65536)).toThrow(/takes 0 to 65535/);
    expect(() => machineOf("Mux16").set("sel", 2)).toThrow(/takes 0 to 1/);
  });
});

// ---- the ALU -----------------------------------------------------------------------------------------
describe("ALU", () => {
  type Controls = { zx: number; nx: number; zy: number; ny: number; f: number; no: number };
  const controls = (b: number[]): Controls => ({ zx: b[0], nx: b[1], zy: b[2], ny: b[3], f: b[4], no: b[5] });

  // The eighteen functions with their control bits (zx nx zy ny f no), derived by hand from the rule
  // "zero x, invert x, zero y, invert y, add or AND, invert out", and plain arithmetic for the result.
  const TABLE: { name: string; bits: number[]; fn: (x: number, y: number) => number }[] = [
    { name: "0", bits: [1, 0, 1, 0, 1, 0], fn: () => 0 },
    { name: "1", bits: [1, 1, 1, 1, 1, 1], fn: () => 1 },
    { name: "-1", bits: [1, 1, 1, 0, 1, 0], fn: () => 0xffff },
    { name: "x", bits: [0, 0, 1, 1, 0, 0], fn: x => x },
    { name: "y", bits: [1, 1, 0, 0, 0, 0], fn: (_, y) => y },
    { name: "!x", bits: [0, 0, 1, 1, 0, 1], fn: x => 0xffff - x },
    { name: "!y", bits: [1, 1, 0, 0, 0, 1], fn: (_, y) => 0xffff - y },
    { name: "-x", bits: [0, 0, 1, 1, 1, 1], fn: x => (65536 - x) % 65536 },
    { name: "-y", bits: [1, 1, 0, 0, 1, 1], fn: (_, y) => (65536 - y) % 65536 },
    { name: "x+1", bits: [0, 1, 1, 1, 1, 1], fn: x => (x + 1) % 65536 },
    { name: "y+1", bits: [1, 1, 0, 1, 1, 1], fn: (_, y) => (y + 1) % 65536 },
    { name: "x-1", bits: [0, 0, 1, 1, 1, 0], fn: x => (x + 65535) % 65536 },
    { name: "y-1", bits: [1, 1, 0, 0, 1, 0], fn: (_, y) => (y + 65535) % 65536 },
    { name: "x+y", bits: [0, 0, 0, 0, 1, 0], fn: (x, y) => (x + y) % 65536 },
    { name: "x-y", bits: [0, 1, 0, 0, 1, 1], fn: (x, y) => (x - y + 65536) % 65536 },
    { name: "y-x", bits: [0, 0, 0, 1, 1, 1], fn: (x, y) => (y - x + 65536) % 65536 },
    { name: "x&y", bits: [0, 0, 0, 0, 0, 0], fn: (x, y) => bitwise16(x, y, (p, q) => p & q) },
    { name: "x|y", bits: [0, 1, 0, 1, 0, 1], fn: (x, y) => bitwise16(x, y, (p, q) => p | q) },
  ];

  /** The control-bit semantics written out again, bit by bit, with a ripple-carry adder. */
  function aluByBits(x: number, y: number, c: Controls): { out: number; zr: number; ng: number } {
    let xs = lanes(x);
    let ys = lanes(y);
    if (c.zx) xs = xs.map(() => 0);
    if (c.nx) xs = xs.map(b => 1 - b);
    if (c.zy) ys = ys.map(() => 0);
    if (c.ny) ys = ys.map(b => 1 - b);
    let r: number[];
    if (c.f) {
      r = [];
      let carry = 0;
      for (let i = 0; i < 16; i++) {
        const s = xs[i] + ys[i] + carry;
        r.push(s % 2);
        carry = s >= 2 ? 1 : 0;
      }
    } else {
      r = xs.map((b, i) => b * ys[i]);
    }
    if (c.no) r = r.map(b => 1 - b);
    return { out: fromBits(r), zr: r.every(b => b === 0) ? 1 : 0, ng: r[15] };
  }

  const operands: [number, number][] = [];
  for (const a of EDGE16) for (const b of EDGE16) operands.push([a, b]);
  const random = randomWords(0xa1b2, 400);
  for (let i = 0; i + 1 < random.length; i += 2) operands.push([random[i], random[i + 1]]);

  it("computes each of the eighteen functions of the Hack ALU, by name", () => {
    const m = machineOf("ALU");
    for (const row of TABLE) {
      for (const [x, y] of operands) {
        const got = evalWith(m, { x, y, ...controls(row.bits) });
        const want = row.fn(x, y);
        if (got.out !== want) expect(got.out, `${row.name} with x=${x}, y=${y}`).toBe(want);
        expect(got.zr, `${row.name} zr (x=${x}, y=${y})`).toBe(want === 0 ? 1 : 0);
        expect(got.ng, `${row.name} ng (x=${x}, y=${y})`).toBe(want >= 32768 ? 1 : 0);
      }
    }
  });

  it("matches a bit-by-bit model for all 64 control settings, including the unnamed ones", () => {
    const m = machineOf("ALU");
    for (let code = 0; code < 64; code++) {
      const c = controls([5, 4, 3, 2, 1, 0].map(shift => bitAt(code, shift)));
      for (const [x, y] of operands.slice(0, 60)) {
        const got = evalWith(m, { x, y, ...c });
        const want = aluByBits(x, y, c);
        if (got.out !== want.out || got.zr !== want.zr || got.ng !== want.ng) {
          expect({ out: got.out, zr: got.zr, ng: got.ng }, `controls ${JSON.stringify(c)} x=${x} y=${y}`).toEqual(want);
        }
      }
    }
  });

  it("reports the flags for hand-picked results", () => {
    const m = machineOf("ALU");
    const zeroCtl = controls([1, 0, 1, 0, 1, 0]);
    expect(evalWith(m, { x: 123, y: 456, ...zeroCtl })).toEqual({ out: 0, zr: 1, ng: 0 });
    const minusOne = controls([1, 1, 1, 0, 1, 0]);
    expect(evalWith(m, { x: 0, y: 0, ...minusOne })).toEqual({ out: 0xffff, zr: 0, ng: 1 });
    const add = controls([0, 0, 0, 0, 1, 0]);
    expect(evalWith(m, { x: 0x7fff, y: 1, ...add })).toEqual({ out: 0x8000, zr: 0, ng: 1 }); // wraps into the sign bit
    expect(evalWith(m, { x: 0xffff, y: 1, ...add })).toEqual({ out: 0, zr: 1, ng: 0 });
    expect(evalWith(m, { x: 5, y: 3, ...add })).toEqual({ out: 8, zr: 0, ng: 0 });
  });

  /** First place where an ALU machine disagrees with the by-name table or its flags, or undefined. */
  function firstWrongRow(m: Machine): string | undefined {
    for (const row of TABLE) {
      for (const [x, y] of operands) {
        const got = evalWith(m, { x, y, ...controls(row.bits) });
        const want = row.fn(x, y);
        if (got.out !== want) return `${row.name} with x=${x}, y=${y}: out is ${got.out}, expected ${want}`;
        if (got.zr !== (want === 0 ? 1 : 0)) return `${row.name} with x=${x}, y=${y}: zr is ${got.zr}`;
        if (got.ng !== (want >= 32768 ? 1 : 0)) return `${row.name} with x=${x}, y=${y}: ng is ${got.ng}`;
      }
    }
    return undefined;
  }

  it("mutation check: the by-name oracle passes the real ALU and catches each deliberately wrong one", () => {
    expect(firstWrongRow(machineOf("ALU"))).toBeUndefined();
    const real = getBuiltin("ALU")!;
    const mutant = (name: string, change: (v: Record<string, number>, r: Record<string, number>) => Record<string, number>): Machine => {
      registerBuiltin({
        ...real, name,
        create: () => { const inner = real.create(); return { eval: v => change(v, inner.eval(v)) }; },
      });
      return machineOf(name);
    };
    // Each mutant feeds the real ALU a wrong control bit, or reports a wrong flag.
    const withInputs = (change: (v: Record<string, number>) => Record<string, number>) => (v: Record<string, number>) => real.create().eval(change(v));
    const mutants: [string, Machine][] = [
      ["nx and ny swapped", mutant("TestAluSwappedNegations", withInputs(v => ({ ...v, nx: v.ny, ny: v.nx })))],
      ["f ignored (always adds)", mutant("TestAluAlwaysAdds", withInputs(v => ({ ...v, f: 1 })))],
      ["no ignored", mutant("TestAluNoOutputInvert", withInputs(v => ({ ...v, no: 0 })))],
      ["zx ignored", mutant("TestAluXNotZeroed", withInputs(v => ({ ...v, zx: 0 })))],
      ["zy and zx swapped", mutant("TestAluSwappedZeroes", withInputs(v => ({ ...v, zx: v.zy, zy: v.zx })))],
      ["flags swapped", mutant("TestAluFlagsSwapped", (_, r) => ({ out: r.out, zr: r.ng, ng: r.zr }))],
      ["zr also set for 0xFFFF", mutant("TestAluZrOnAllOnes", (_, r) => ({ out: r.out, zr: r.out === 0 || r.out === 0xffff ? 1 : 0, ng: r.ng }))],
      ["ng ignores the sign bit", mutant("TestAluNgWrong", (_, r) => ({ out: r.out, zr: r.zr, ng: r.out > 40000 ? 1 : 0 }))],
    ];
    for (const [label, m] of mutants) expect(firstWrongRow(m), label).toBeDefined();
  });
});

// ---- sequential chips ----------------------------------------------------------------------------------
describe("Bit, Register and DFF", () => {
  it("DFF: out after a cycle is the input from before it, starting at 0", () => {
    const m = machineOf("DFF");
    expect(m.get("out")).toBe(0);
    m.set("in", 1); m.tick();
    expect(m.get("out")).toBe(0); // still the old value between tick and tock
    m.tock();
    expect(m.get("out")).toBe(1);
    m.set("in", 0); m.step();
    expect(m.get("out")).toBe(0);
  });

  it("Bit follows a model of 'out = load ? in : out' over 300 seeded-random cycles", () => {
    const m = machineOf("Bit");
    const next = lcg(11);
    let stored = 0;
    for (let cycle = 0; cycle < 300; cycle++) {
      const input = (next() >>> 20) & 1;
      const load = (next() >>> 21) & 1;
      m.set("in", input); m.set("load", load);
      m.tick();
      expect(m.get("out"), `cycle ${cycle} between tick and tock`).toBe(stored);
      m.tock();
      if (load) stored = input;
      expect(m.get("out"), `cycle ${cycle} after tock`).toBe(stored);
    }
  });

  it("Register follows the same model with 16-bit values", () => {
    const m = machineOf("Register");
    const next = lcg(12);
    let stored = 0;
    for (let cycle = 0; cycle < 300; cycle++) {
      const input = high16(next());
      const load = (next() >>> 20) & 1;
      m.set("in", input); m.set("load", load);
      m.tick();
      expect(m.get("out")).toBe(stored);
      m.tock();
      if (load) stored = input;
      expect(m.get("out"), `cycle ${cycle}`).toBe(stored);
    }
  });

  it("their outputs do not read the inputs combinationally (the comb map is true)", () => {
    for (const name of ["DFF", "Bit", "Register", "PC"]) {
      const m = machineOf(name);
      const chip = getBuiltin(name)!;
      const before = evalWith(m, {}).out;
      for (const pin of chip.inputs) {
        m.set(pin.name, pin.width === 1 ? 1 : 0x1234);
        m.eval();
        expect(m.get("out"), `${name}: out changed when ${pin.name} changed`).toBe(before);
      }
    }
  });

  it("Register masks nothing it should not: all 16 bits are stored", () => {
    const m = machineOf("Register");
    for (const value of EDGE16) {
      m.set("in", value); m.set("load", 1); m.step();
      expect(m.get("out")).toBe(value);
    }
  });
});

describe("RAM chips", () => {
  const sizes: [string, number][] = [["RAM8", 8], ["RAM64", 64], ["RAM512", 512], ["RAM4K", 4096], ["RAM16K", 16384]];

  for (const [name, size] of sizes) {
    it(`${name}: ${size} words, behaves like an array under 400 seeded-random cycles`, () => {
      const m = machineOf(name);
      const model = new Array<number>(size).fill(0);
      const next = lcg(size);
      for (let cycle = 0; cycle < 400; cycle++) {
        // Aim at the first, last and random words so edge addresses are exercised often.
        const pick = next() >>> 28;
        const address = pick === 0 ? 0 : pick === 1 ? size - 1 : (next() >>> 8) % size;
        const input = high16(next());
        const load = (next() >>> 24) & 1;
        m.set("address", address); m.set("in", input); m.set("load", load);
        m.tick();
        expect(m.get("out"), `${name} cycle ${cycle}: a write must not show before the tock`).toBe(model[address]);
        m.tock();
        if (load) model[address] = input;
        expect(m.get("out"), `${name} cycle ${cycle}: out at the written address`).toBe(model[address]);
        // Reading is combinational: moving the address changes out without any clock edge.
        const other = (next() >>> 8) % size;
        m.set("address", other); m.eval();
        expect(m.get("out"), `${name} cycle ${cycle}: read of address ${other}`).toBe(model[other]);
      }
    });
  }

  it("RAM64: every word is separate (no two addresses share storage)", () => {
    const m = machineOf("RAM64");
    for (let a = 0; a < 64; a++) { m.set("address", a); m.set("in", a * 1000 + 7); m.set("load", 1); m.step(); }
    m.set("load", 0);
    for (let a = 0; a < 64; a++) { m.set("address", a); m.eval(); expect(m.get("out"), `address ${a}`).toBe(a * 1000 + 7); }
  });

  it("RAM512 and RAM4K: all words keep their own value (full sweep)", () => {
    for (const [name, size] of [["RAM512", 512], ["RAM4K", 4096]] as const) {
      const m = machineOf(name);
      m.set("load", 1);
      for (let a = 0; a < size; a++) { m.set("address", a); m.set("in", (a * 37 + 11) % 65536); m.step(); }
      m.set("load", 0);
      for (let a = 0; a < size; a++) {
        m.set("address", a); m.eval();
        if (m.get("out") !== (a * 37 + 11) % 65536) expect(m.get("out"), `${name} address ${a}`).toBe((a * 37 + 11) % 65536);
      }
    }
  });

  it("with load = 0 nothing is written, even when in changes", () => {
    const m = machineOf("RAM8");
    m.set("address", 5); m.set("in", 1111); m.set("load", 1); m.step();
    m.set("in", 2222); m.set("load", 0); m.step(); m.step();
    expect(m.get("out")).toBe(1111);
  });

  it("their out follows the address but not in or load (the comb map is true)", () => {
    const m = machineOf("RAM8");
    m.set("address", 2); m.set("in", 99); m.set("load", 1); m.step();
    m.set("address", 3); m.eval();
    const other = m.get("out");
    m.set("in", 12345); m.set("load", 1); m.eval();
    expect(m.get("out")).toBe(other);
    m.set("address", 2); m.eval();
    expect(m.get("out")).toBe(99);
  });

  it("a machine reset clears the memory", () => {
    const m = machineOf("RAM8");
    m.set("address", 3); m.set("in", 7); m.set("load", 1); m.step();
    expect(m.get("out")).toBe(7);
    m.reset();
    m.set("address", 3); m.eval();
    expect(m.get("out")).toBe(0);
  });

  it("an address outside the memory is a note, not a crash (called directly)", () => {
    const chip = getBuiltin("RAM8")!;
    const instance = chip.create();
    const messages: string[] = [];
    instance.report = message => messages.push(message);
    expect(instance.eval({ in: 0, load: 0, address: 9 })).toEqual({ out: 0 });
    instance.tick!({ in: 5, load: 1, address: 12 });
    instance.tock!();
    expect(messages).toEqual([
      "RAM address 9 is outside 0..7, so a read returned 0.",
      "RAM address 12 is outside 0..7, so a write was ignored.",
    ]);
    expect(instance.eval({ in: 0, load: 0, address: 7 })).toEqual({ out: 0 });
    // A write at the last valid word still works afterwards.
    instance.tick!({ in: 41, load: 1, address: 7 });
    instance.tock!();
    expect(instance.eval({ in: 0, load: 0, address: 7 })).toEqual({ out: 41 });
  });

  it("the instance helpers read, write and snapshot words outside the clock, with range checks", () => {
    const instance = getBuiltin("RAM8")!.create() as RamInstance;
    expect(instance).toBeInstanceOf(RamInstance);
    instance.write(3, 0x1ffff); // only 16 bits are kept
    instance.write(8, 5);       // out of range: ignored
    instance.write(-1, 5);
    expect(instance.read(3)).toBe(0xffff);
    expect(instance.read(8)).toBe(0);
    expect(Array.from(instance.snapshot())).toEqual([0, 0, 0, 0xffff, 0, 0, 0, 0]);
    const copy = instance.snapshot();
    copy[0] = 9;
    expect(instance.read(0)).toBe(0); // a snapshot is a copy
    instance.reset();
    expect(instance.read(3)).toBe(0);
  });
});

describe("PC", () => {
  // A hand-derived sequence: count, load, load beats inc, reset beats load and inc, hold, wrap.
  const SEQUENCE: { in?: number; load?: number; inc?: number; reset?: number; out: number }[] = [
    { inc: 1, out: 1 },
    { inc: 1, out: 2 },
    { in: 100, load: 1, out: 100 },
    { inc: 1, out: 101 },
    { in: 7, load: 1, inc: 1, out: 7 },
    { in: 9, load: 1, inc: 1, reset: 1, out: 0 },
    { in: 5, out: 0 },
    { inc: 1, out: 1 },
    { in: 0xffff, load: 1, out: 0xffff },
    { inc: 1, out: 0 },
  ];
  function firstWrongCycle(m: Machine): string | undefined {
    if (m.get("out") !== 0) return "does not start at 0";
    for (let i = 0; i < SEQUENCE.length; i++) {
      const s = SEQUENCE[i];
      m.set("in", s.in ?? 0); m.set("load", s.load ?? 0); m.set("inc", s.inc ?? 0); m.set("reset", s.reset ?? 0);
      m.step();
      if (m.get("out") !== s.out) return `cycle ${i + 1}: out is ${m.get("out")}, expected ${s.out}`;
    }
    return undefined;
  }

  it("follows the hand-derived sequence: inc, inc, load, inc, load beats inc, reset beats load, hold, wrap", () => {
    expect(firstWrongCycle(machineOf("PC"))).toBeUndefined();
  });

  it("mutation check: the sequence catches a PC with the priorities wrong", () => {
    const real = getBuiltin("PC")!;
    const mutant = (name: string, change: (i: Record<string, number>) => Record<string, number>): Machine => {
      registerBuiltin({
        ...real, name,
        create: () => {
          const inner = real.create();
          return { eval: i => inner.eval(i), tick: i => inner.tick!(change(i)), tock: () => inner.tock!(), reset: () => inner.reset!() };
        },
      });
      return machineOf(name);
    };
    const mutants: [string, Machine][] = [
      ["load beats reset", mutant("TestPcLoadBeatsReset", i => ({ ...i, reset: i.load ? 0 : i.reset }))],
      ["inc beats load", mutant("TestPcIncBeatsLoad", i => ({ ...i, load: i.inc ? 0 : i.load }))],
      ["reset ignored", mutant("TestPcNoReset", i => ({ ...i, reset: 0 }))],
      ["inc ignored", mutant("TestPcNoInc", i => ({ ...i, inc: 0 }))],
      ["load ignored", mutant("TestPcNoLoad", i => ({ ...i, load: 0 }))],
    ];
    for (const [label, m] of mutants) expect(firstWrongCycle(m), label).toBeDefined();
  });

  it("matches a priority model (reset > load > inc > hold) over 500 seeded-random cycles", () => {
    const m = machineOf("PC");
    const next = lcg(99);
    let model = 0;
    for (let cycle = 0; cycle < 500; cycle++) {
      const word = next();
      const input = high16(word);
      const load = (word >>> 3) & 1;
      const inc = (word >>> 4) & 1;
      const reset = ((word >>> 5) & 7) === 0 ? 1 : 0;
      m.set("in", input); m.set("load", load); m.set("inc", inc); m.set("reset", reset);
      m.tick();
      expect(m.get("out")).toBe(model);
      m.tock();
      if (reset) model = 0; else if (load) model = input; else if (inc) model = (model + 1) % 65536;
      expect(m.get("out"), `cycle ${cycle}`).toBe(model);
    }
  });

  it("the instance classes are exported for tools that read state directly", () => {
    const pc = getBuiltin("PC")!.create() as PcInstance;
    expect(pc).toBeInstanceOf(PcInstance);
    pc.tick!({ in: 0, load: 0, inc: 1, reset: 0 });
    pc.tock!();
    expect(pc.peek()).toBe(1);
    const bit = getBuiltin("Bit")!.create() as WordInstance;
    expect(bit).toBeInstanceOf(WordInstance);
    bit.tick!({ in: 1, load: 1 });
    bit.tock!();
    expect(bit.peek()).toBe(1);
  });
});

// ---- Machine.builtin(): reaching the instance of a built-in part ---------------------------------------------
describe("reaching built-in instances through the machine", () => {
  const source = "CHIP Two { IN address[3], in[16], load; OUT out[16]; PARTS: RAM8(in=in, load=load, address=address, out=mid); RAM8(in=mid, load=load, address=address, out=out); }";
  function two(): Machine {
    const built = Machine.build(source, makeLibrary({}));
    expect(built.diagnostics).toEqual([]);
    return built.machine!;
  }

  it("finds an instance by path and by a unique chip name, and refuses an ambiguous name", () => {
    const m = two();
    expect(m.builtin("Two/0:RAM8")).toBeInstanceOf(RamInstance);
    expect(m.builtin("1:RAM8")).toBeInstanceOf(RamInstance);
    expect(m.builtin("0:RAM8")).not.toBe(m.builtin("1:RAM8"));
    expect(m.builtin("RAM8")).toBeUndefined();           // two of them: no guess
    expect(m.builtin("RAM64")).toBeUndefined();
    expect(m.builtin("")).toBeUndefined();
    expect(m.builtins().map(b => `${b.path} ${b.chip}`)).toEqual(["Two/0:RAM8 RAM8", "Two/1:RAM8 RAM8"]);
  });

  it("a state loaded straight into an instance shows at the very next read of a pin", () => {
    const m = two();
    m.set("address", 5);
    m.eval();                                          // settled: nothing is waiting to be recomputed
    expect(m.get("mid")).toBe(0);
    (m.builtin("0:RAM8") as RamInstance).write(5, 4242);
    expect(m.get("mid")).toBe(4242);                   // builtin() marks the machine for a fresh settle
    expect(m.get("out")).toBe(0);                      // the second RAM is still empty
  });

  it("a state loaded straight into an instance is visible after the next eval", () => {
    const m = two();
    const first = m.builtin("0:RAM8") as RamInstance;
    first.write(4, 321);
    m.set("address", 4);
    m.eval();
    expect(m.get("out")).toBe(0); // the second RAM is still empty
    const second = m.builtin("Two/1:RAM8") as RamInstance;
    second.write(4, 654);
    m.eval();
    expect(m.get("out")).toBe(654);
  });
});

// ---- mutation checks for the rest -------------------------------------------------------------------------
describe("mutation checks: small oracles catch deliberately wrong chips", () => {
  function mutantMachine(base: string, name: string, wrap: (inner: BuiltinInstance) => BuiltinInstance): Machine {
    const real = getBuiltin(base)!;
    registerBuiltin({ ...real, name, create: () => wrap(real.create()) });
    return machineOf(name);
  }
  /** Each oracle returns true when the machine misbehaves. */
  const addIsWrong = (m: Machine): boolean => EDGE16.some(a => EDGE16.some(b => evalWith(m, { a, b }).out !== (a + b) % 65536));
  const mux4IsWrong = (m: Machine): boolean => {
    const data = [1111, 2222, 3333, 4444];
    return [0, 1, 2, 3].some(sel => evalWith(m, { a: data[0], b: data[1], c: data[2], d: data[3], sel }).out !== data[sel]);
  };
  const ramIsWrong = (m: Machine): boolean => {
    m.set("address", 2); m.set("in", 5); m.set("load", 1); m.step();
    m.set("in", 9); m.set("load", 0); m.step();      // must not write
    m.set("address", 3); m.eval();
    const neighbour = m.get("out");
    m.set("address", 2); m.eval();
    return m.get("out") !== 5 || neighbour !== 0;
  };
  const bitIsWrong = (m: Machine): boolean => {
    const cycle = (input: number, load: number): number => { m.set("in", input); m.set("load", load); m.step(); return m.get("out"); };
    return [cycle(1, 1), cycle(0, 0), cycle(0, 1), cycle(1, 0)].join() !== "1,1,0,0";
  };

  it("the real chips pass their small oracles", () => {
    expect(addIsWrong(machineOf("Add16"))).toBe(false);
    expect(mux4IsWrong(machineOf("Mux4Way16"))).toBe(false);
    expect(ramIsWrong(machineOf("RAM8"))).toBe(false);
    expect(bitIsWrong(machineOf("Bit"))).toBe(false);
  });

  it("and the mutants do not", () => {
    expect(addIsWrong(mutantMachine("Add16", "TestAddIsOr", () => ({ eval: v => ({ out: v.a | v.b }) })))).toBe(true);
    expect(addIsWrong(mutantMachine("Add16", "TestAddOffByOne", inner => ({ eval: v => inner.eval({ a: v.a, b: (v.b + 1) & 0xffff }) })))).toBe(true);
    expect(mux4IsWrong(mutantMachine("Mux4Way16", "TestMux4SelSwapped", inner => ({ eval: v => inner.eval({ ...v, sel: ((v.sel & 1) << 1) | (v.sel >> 1) }) })))).toBe(true);
    expect(ramIsWrong(mutantMachine("RAM8", "TestRamAlwaysWrites", inner => ({
      eval: v => inner.eval(v), tick: v => inner.tick!({ ...v, load: 1 }), tock: () => inner.tock!(), reset: () => inner.reset!(),
    })))).toBe(true);
    expect(ramIsWrong(mutantMachine("RAM8", "TestRamIgnoresAddressOnWrite", inner => ({
      eval: v => inner.eval(v), tick: v => inner.tick!({ ...v, address: 0 }), tock: () => inner.tock!(), reset: () => inner.reset!(),
    })))).toBe(true);
    expect(bitIsWrong(mutantMachine("Bit", "TestBitIgnoresLoad", inner => ({
      eval: v => inner.eval(v), tick: v => inner.tick!({ ...v, load: 1 }), tock: () => inner.tock!(), reset: () => inner.reset!(),
    })))).toBe(true);
  });
});

// ---- adding a built-in ------------------------------------------------------------------------------------
describe("registerBuiltin", () => {
  function parity(name = "TestParity8"): BuiltinChip {
    return {
      name, clocked: false,
      inputs: [{ name: "in", width: 8 }], outputs: [{ name: "out", width: 1 }],
      doc: { summary: "Test chip: out is 1 when an odd number of the input bits are 1.", pins: { in: "Eight bits.", out: "The parity." } },
      create: () => ({ eval: inputs => ({ out: Array.from({ length: 8 }, (_, i) => bitAt(inputs.in, i)).reduce((s, b) => s + b, 0) % 2 }) }),
    };
  }

  it("makes a chip usable in learner source, with its documentation", () => {
    registerBuiltin(parity());
    const built = Machine.build("CHIP P { IN x[8]; OUT p; PARTS: TestParity8(in=x, out=p); }", makeLibrary({}));
    expect(built.diagnostics).toEqual([]);
    const m = built.machine!;
    for (let v = 0; v < 256; v++) {
      m.set("x", v); m.eval();
      expect(m.get("p"), `parity(${v})`).toBe(Array.from({ length: 8 }, (_, i) => bitAt(v, i)).filter(b => b === 1).length % 2);
    }
    expect(describeChip("TestParity8")).toMatchObject({ kind: "reference", comb: { out: ["in"] } });
    expect(builtinNames()).toContain("TestParity8");
  });

  it("a later registration of the same name replaces the earlier one for new builds", () => {
    registerBuiltin(parity("TestReplace"));
    const replaced: BuiltinChip = { ...parity("TestReplace"), create: () => ({ eval: () => ({ out: 1 }) }) };
    registerBuiltin(replaced);
    const m = Machine.build("CHIP P { IN x[8]; OUT p; PARTS: TestReplace(in=x, out=p); }", makeLibrary({})).machine!;
    m.set("x", 0); m.eval();
    expect(m.get("p")).toBe(1);
  });

  it("refuses definitions that would confuse the engine, saying why", () => {
    expect(() => registerBuiltin({ ...parity(), name: "Nand" })).toThrow(HdlError);
    expect(() => registerBuiltin({ ...parity(), name: "DFF" })).toThrow("Nand and DFF are the fixed primitives.");
    expect(() => registerBuiltin({ ...parity(), name: "9lives" })).toThrow("the name must be an identifier");
    expect(() => registerBuiltin({ ...parity(), name: "PARTS" })).toThrow('"PARTS" is a reserved word');
    expect(() => registerBuiltin({ ...parity(), inputs: [{ name: "in", width: 0 }] })).toThrow('pin "in" must be 1..32 bits wide');
    expect(() => registerBuiltin({ ...parity(), inputs: [{ name: "in", width: 33 }] })).toThrow("1..32 bits wide");
    expect(() => registerBuiltin({ ...parity(), inputs: [{ name: "in", width: 8 }], outputs: [{ name: "in", width: 1 }] })).toThrow('pin name "in" is used twice');
    expect(() => registerBuiltin({ ...parity(), inputs: [{ name: "true", width: 1 }] })).toThrow("is not a valid pin name");
    expect(() => registerBuiltin({ ...parity(), comb: { nothing: ["in"] } })).toThrow('comb lists "nothing", which is not an output pin');
    expect(() => registerBuiltin({ ...parity(), comb: { out: ["nope"] } })).toThrow('reads "nope", which is not an input pin');
    expect(() => registerBuiltin({ ...parity(), create: undefined as unknown as BuiltinChip["create"] })).toThrow("no create() function");
    expect(() => registerBuiltin({ ...parity(), doc: undefined as unknown as BuiltinChip["doc"] })).toThrow("needs doc.summary");
  });

  it("the shipped primitives cannot be replaced by registering over them", () => {
    const before = getBuiltin("Nand");
    expect(() => registerBuiltin({ ...parity(), name: "Nand" })).toThrow();
    expect(getBuiltin("Nand")).toBe(before);
  });
});
