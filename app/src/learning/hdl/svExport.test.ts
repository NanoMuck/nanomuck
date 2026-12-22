import { describe, expect, it } from "vitest";
import { HDL_SOLUTIONS as F, describeWithSolutions } from "../testSolutions";
import { REFERENCE_CHIPS } from "./builtins";
import { makeLibrary } from "./library";
import { parseChip } from "./parser";
import { Machine } from "./simulate";
import { exportSystemVerilog, generateTestbench, svConstant, svLiteral, svName, type SvExport } from "./svExport";
import { SvSim, parseSv, runBench } from "./svSim";
import { SV_COMBINATIONAL_TEMPLATES, SV_KEYWORDS } from "./svTemplates";
import * as C from "./testChips";
import { getBuiltin, registerBuiltin, type BuiltinChip, type PinSpec } from "./types";
import { runVectors, tableFromOracle, type VectorTable } from "./vectors";

// The exported modules and the generated testbench are executed by svSim.ts, a small
// simulator of the SystemVerilog subset written from the language rules, and compared with the HDL
// engine. The expected text of small modules is written out by hand from the HDL source.

const bit = (name: string): PinSpec => ({ name, width: 1 });
const bus = (name: string, width: number): PinSpec => ({ name, width });
const libraryWith = (extra: Record<string, string> = {}) => makeLibrary({ learner: { ...C.TEST_CHIPS, ...extra } });
/** The maintainer circuits for the exercises instead of the original test circuits: only inside describeWithSolutions. */
const solutionsWith = (extra: Record<string, string> = {}) => makeLibrary({ learner: { ...F.FIXTURE_LIBRARY, ...extra } });

function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state; };
}

function exportOk(top: string, extra: Record<string, string> = {}, library = libraryWith(extra)): SvExport {
  const result = exportSystemVerilog(top, library);
  expect(result.diagnostics.filter(d => d.severity === "error"), top).toEqual([]);
  return result;
}
const fileText = (exp: SvExport, path: string): string => exp.files.find(f => f.path === path)!.text;

/** Every input vector of a chip when there are few input bits, otherwise `count` seeded-random ones. */
function vectorsFor(pins: PinSpec[], count: number, seed: number): Record<string, number>[] {
  const bits = pins.reduce((s, p) => s + p.width, 0);
  const result: Record<string, number>[] = [];
  if (bits <= 8) {
    for (let n = 0; n < 2 ** bits; n++) {
      let rest = n;
      const v: Record<string, number> = {};
      for (const pin of pins) { v[pin.name] = rest % 2 ** pin.width; rest = Math.floor(rest / 2 ** pin.width); }
      result.push(v);
    }
    return result;
  }
  const next = lcg(seed);
  for (let i = 0; i < count; i++) {
    const v: Record<string, number> = {};
    for (const pin of pins) v[pin.name] = i === 0 ? 0 : i === 1 ? 2 ** pin.width - 1 : (next() >>> (32 - pin.width)) >>> 0;
    result.push(v);
  }
  return result;
}

/** Drive the HDL machine and the exported design with the same inputs and compare every output. */
function expectSameCombinational(machine: Machine, sim: SvSim, vectors: Record<string, number>[], label: string): void {
  for (const v of vectors) {
    for (const [pin, value] of Object.entries(v)) { machine.set(pin, value); sim.set(svName(pin), value); }
    machine.eval();
    for (const out of machine.outputs) {
      const got = sim.get(svName(out.name));
      if (got !== machine.get(out.name)) expect(got, `${label} ${JSON.stringify(v)} -> ${out.name}`).toBe(machine.get(out.name));
    }
  }
}

function wrapperSource(chip: BuiltinChip): string {
  const decl = (p: PinSpec): string => (p.width === 1 ? p.name : `${p.name}[${p.width}]`);
  const bindings = [...chip.inputs, ...chip.outputs].map(p => `${p.name}=${p.name}`).join(", ");
  return `CHIP Wrap { IN ${chip.inputs.map(decl).join(", ")}; OUT ${chip.outputs.map(decl).join(", ")}; PARTS: ${chip.name}(${bindings}); }`;
}

// ---- names and literals -------------------------------------------------------------------------------
describe("svName, svConstant, svLiteral", () => {
  it("adds an underscore to SystemVerilog keywords only, and keywords are case sensitive", () => {
    for (const word of ["input", "output", "wire", "module", "always", "reg", "logic", "begin", "end", "case", "xor", "and", "or", "not", "nand", "type", "string"]) {
      expect(svName(word), word).toBe(`${word}_`);
    }
    for (const word of ["a", "in", "out", "sel", "Mux", "Module", "Input", "x1", "clk"]) expect(svName(word), word).toBe(word);
    expect(SV_KEYWORDS.has("module")).toBe(true);
    expect(SV_KEYWORDS.size).toBeGreaterThan(200);
  });

  it("writes the constants true and false as sized literals of the width the pin needs", () => {
    expect(svConstant(1, 1)).toBe("1'b1");
    expect(svConstant(0, 1)).toBe("1'b0");
    expect(svConstant(1, 3)).toBe("3'h7");
    expect(svConstant(1, 5)).toBe("5'h1f");
    expect(svConstant(1, 8)).toBe("8'hff");
    expect(svConstant(1, 16)).toBe("16'hffff");
    expect(svConstant(1, 18)).toBe("18'h3ffff");
    expect(svConstant(1, 32)).toBe("32'hffffffff");
    expect(svConstant(0, 8)).toBe("8'h0");
    expect(svConstant(0, 32)).toBe("32'h0");
  });

  it("writes test values as sized literals", () => {
    expect(svLiteral(1, 1)).toBe("1'b1");
    expect(svLiteral(0, 1)).toBe("1'b0");
    expect(svLiteral(5, 4)).toBe("4'h5");
    expect(svLiteral(0xbeef, 16)).toBe("16'hbeef");
    expect(svLiteral(4294967295, 32)).toBe("32'hffffffff");
  });

  it("constants parse back to all ones and all zeros (checked by the SV subset parser)", () => {
    const sim = new SvSim([{ path: "t.sv", text: `module T (output wire [17:0] ones, output wire [17:0] zeros);\n  assign ones = ${svConstant(1, 18)};\n  assign zeros = ${svConstant(0, 18)};\nendmodule\n` }], "T");
    expect(sim.get("ones")).toBe(2 ** 18 - 1);
    expect(sim.get("zeros")).toBe(0);
  });
});

// ---- the text of an export ------------------------------------------------------------------------------
describe("exportSystemVerilog: files and text", () => {
  it("exports Imply as Nand.sv, DFF.sv and Imply.sv, with the exact text written by hand", () => {
    const exp = exportOk("Imply");
    expect(exp.files.map(f => f.path)).toEqual(["Nand.sv", "DFF.sv", "Imply.sv"]);
    expect(exp).toMatchObject({ top: "Imply", clocked: false, clockPort: undefined, diagnostics: [] });
    const pragmas = [
      "/* verilator lint_off UNUSEDSIGNAL */", "/* verilator lint_off UNOPTFLAT */",
      "/* verilator lint_off PINCONNECTEMPTY */", "/* verilator lint_off DECLFILENAME */",
    ];
    expect(fileText(exp, "Nand.sv")).toBe([
      "// Generated by NanoMuck: the Nand primitive.", ...pragmas,
      "module Nand (", "  input  wire a,", "  input  wire b,", "  output wire out", ");", "  assign out = ~(a & b);", "endmodule", "",
    ].join("\n"));
    expect(fileText(exp, "DFF.sv")).toBe([
      "// Generated by NanoMuck: the DFF primitive.", ...pragmas,
      "module DFF (", "  input  wire clk,", "  input  wire in,", "  output wire out", ");",
      "  // One bit of state that starts at 0, like the simulator.",
      "  logic state = 1'b0;", "  always_ff @(posedge clk) state <= in;", "  assign out = state;", "endmodule", "",
    ].join("\n"));
    expect(fileText(exp, "Imply.sv")).toBe([
      "// Generated by NanoMuck from the chip Imply. Structural export for the SystemVerilog bridge;",
      "// a learning design, not a tape-out ready chip.", ...pragmas,
      "module Imply (", "  input  wire a,", "  input  wire b,", "  output wire out", ");",
      "  wire n;", "  Nand u0 (.a(a), .b(b), .out(n));", "  Nand u1 (.a(a), .b(n), .out(out));", "endmodule", "",
    ].join("\n"));
  });

  it("lists the learner chips leaves first and the top last, and connects bits by hand-derived part selects", () => {
    const exp = exportOk("Sub4");
    expect(exp.files.map(f => f.path)).toEqual(["Nand.sv", "DFF.sv", "Xor.sv", "Imply.sv", "TakeBit.sv", "Sub4.sv"]);
    const sub4 = fileText(exp, "Sub4.sv");
    for (const line of [
      "module Sub4 (", "  input  wire [3:0] a,", "  input  wire [3:0] b,", "  input  wire bin,", "  output wire [3:0] out,", "  output wire bout", ");",
      "  wire k0;", "  wire k1;", "  wire k2;",
      "  TakeBit u0 (.a(a[0]), .b(b[0]), .c(bin), .diff(out[0]), .borrow(k0));",
      "  TakeBit u1 (.a(a[1]), .b(b[1]), .c(k0), .diff(out[1]), .borrow(k1));",
      "  TakeBit u2 (.a(a[2]), .b(b[2]), .c(k1), .diff(out[2]), .borrow(k2));",
      "  TakeBit u3 (.a(a[3]), .b(b[3]), .c(k2), .diff(out[3]), .borrow(bout));",
      "endmodule",
    ]) expect(sub4, line).toContain(line);
    expect(fileText(exp, "TakeBit.sv")).toContain("  Nand u4 (.a(p), .b(q), .out(borrow));");
  });

  it("every file is one module named like the file; every instantiated module and port exists", () => {
    for (const top of ["Imply", "Sub4", "Down4", "ShiftRegister4", "Guard", "Order"]) {
      const exp = exportOk(top);
      const modules = new Map(exp.files.map(f => { const parsed = parseSv(f.text); expect(parsed, f.path).toHaveLength(1); return [f.path, parsed[0]]; }));
      const byName = new Map([...modules.values()].map(m => [m.name, m]));
      for (const [path, mod] of modules) {
        expect(path, `${top}: file name`).toBe(`${mod.name}.sv`);
        expect((fileText(exp, path).match(/^module /gm) ?? []).length).toBe(1);
        expect((fileText(exp, path).match(/^endmodule$/gm) ?? []).length).toBe(1);
        for (const inst of mod.insts) {
          const child = byName.get(inst.module);
          expect(child, `${top}/${path}: instance of ${inst.module}`).toBeDefined();
          for (const conn of inst.conns) expect(child!.ports.map(p => p.name), `${top}/${path}: ${inst.module}.${conn.port}`).toContain(conn.port);
          // every input port of the child is connected
          for (const port of child!.ports.filter(p => p.dir === "input")) {
            expect(inst.conns.find(c => c.port === port.name)?.expr, `${top}/${path}: ${inst.module}.${port.name} is connected`).toBeDefined();
          }
        }
      }
      expect(byName.has(exp.top)).toBe(true);
      expect(exp.files[exp.files.length - 1].path).toBe(`${exp.top}.sv`);
    }
  });

  it("keeps the design files simple: no delays, no initial blocks, no latches, always_ff only in DFF.sv", () => {
    for (const top of ["Sub4", "Down4", "ShiftRegister4"]) {
      for (const file of exportOk(top).files) {
        const code = file.text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
        expect(code, file.path).not.toMatch(/\binitial\b/);
        expect(code, file.path).not.toMatch(/#\s*\d/);
        expect(code, file.path).not.toMatch(/\balways_latch\b|\balways\s*@\s*\*|\balways_comb\b/);
        expect(code, file.path).not.toMatch(/\$[a-z]/);
        if (file.path !== "DFF.sv") expect(code, file.path).not.toMatch(/\balways/);
        else expect(code).toMatch(/always_ff @\(posedge clk\)/);
      }
    }
  });

  it("a clocked chip gets one clock input, first in the list, passed to every clocked part and to no other", () => {
    const exp = exportOk("Down4");
    expect(exp).toMatchObject({ top: "Down4", clocked: true, clockPort: "clk" });
    const counter = fileText(exp, "Down4.sv");
    expect(counter).toContain("module Down4 (\n  input  wire clk,\n  input  wire restart,\n  output wire [3:0] out\n);");
    expect(counter).toContain("Delay4 u6 (.clk(clk), .in({d3, d2, d1, d0}), .out(out));");
    // constants become sized literals, and the unused borrow of the subtraction is an empty connection
    expect(counter).toContain("Sub4 u0 (.a(out), .b(4'h0), .bin(1'b1), .out(less), .bout());");
    expect(fileText(exp, "Delay4.sv")).toContain("DFF u1 (.clk(clk), .in(in[1]), .out(out[1]));");
    for (const path of ["Sub4.sv", "TakeBit.sv", "Imply.sv", "Not.sv", "And.sv", "Xor.sv"]) {
      expect(fileText(exp, path), path).not.toMatch(/\bclk\b/);
    }
  });

  it("picks another clock name when the chip already uses clk", () => {
    const holder = "CHIP Holder { IN clk, d; OUT q; PARTS: DFF(in=d, out=q); }";
    const exp = exportOk("Holder", { Holder: holder });
    expect(exp.clockPort).toBe("sb_clk");
    expect(fileText(exp, "Holder.sv")).toContain("module Holder (\n  input  wire sb_clk,\n  input  wire clk,\n  input  wire d,\n  output wire q\n);");
    expect(fileText(exp, "DFF.sv")).toContain("always_ff @(posedge sb_clk)");
    const sim = new SvSim(exp.files, exp.top);
    sim.set("d", 1);
    expect(sim.get("q")).toBe(0);
    sim.step("sb_clk");
    expect(sim.get("q")).toBe(1);
  });

  it("writes bus slices as part-selects and concatenations, most significant part first, and constants as sized literals", () => {
    const wide = `CHIP Wide { IN a[16], b[8], k; OUT out[16], low[8], hi, x[4]; PARTS:
      Not16(in[0..7]=b, in[8..15]=a[0..7], out[0..7]=low, out[8..15]=t);
      Or16(a=a, b=t0, out=out);
      Mux16(a=a, b=false, sel=k, out[0..7]=u1, out[8..15]=u2, out[8]=hi);
      And16(a[0..7]=u1, a[8..15]=u2, b=true, out=t0);
      Or8Way(in=b, out=any);
      Not(in=any, out=x[0]); Not(in=k, out=x[1]); Not(in=k, out=x[2]); Not(in=k, out=x[3]);
    }`;
    const exp = exportOk("Wide", { Wide: wide });
    expect(exp.diagnostics.map(d => d.code)).toEqual(["elab.unused-net"]);   // t is driven and never read: a warning, not an error
    const text = fileText(exp, "Wide.sv");
    expect(text).toContain("  Not16 u0 (.in({a[7:0], b}), .out({t, low}));");
    expect(text).toContain("  And16 u3 (.a({u2, u1}), .b(16'hffff), .out(t0));");
    expect(text).toContain("  Not u5 (.in(any), .out(x[0]));");
    expect(text).toContain("  Not u8 (.in(k), .out(x[3]));");
    expect(text).toContain("  Or8Way u4 (.in(b), .out(any));");
    // An output pin used twice (overlapping slices) goes through a local wire and copies, which is legal everywhere.
    expect(text).toContain("  wire [15:0] u2_2_out;");
    expect(text).toContain("  Mux16 u2_2 (.a(a), .b(16'h0), .sel(k), .out(u2_2_out));");
    expect(text).toContain("  assign u1 = u2_2_out[7:0];");
    expect(text).toContain("  assign u2 = u2_2_out[15:8];");
    expect(text).toContain("  assign hi = u2_2_out[8];");
    // The instance of Or16 had to be renamed because the chip has a net called u1.
    expect(text).toContain("  Or16 u1_2 (.a(a), .b(t0), .out(out));");
  });

  it("and the wide chip computes what the HDL machine computes", () => {
    const wide = `CHIP Wide { IN a[16], b[8], k; OUT out[16], low[8], hi, x[4]; PARTS:
      Not16(in[0..7]=b, in[8..15]=a[0..7], out[0..7]=low, out[8..15]=t);
      Or16(a=a, b=t0, out=out);
      Mux16(a=a, b=false, sel=k, out[0..7]=u1, out[8..15]=u2, out[8]=hi);
      And16(a[0..7]=u1, a[8..15]=u2, b=true, out=t0);
      Or8Way(in=b, out=any);
      Not(in=any, out=x[0]); Not(in=k, out=x[1]); Not(in=k, out=x[2]); Not(in=k, out=x[3]);
    }`;
    const lib = libraryWith({ Wide: wide });
    const machine = Machine.build(wide, lib).machine!;
    const exp = exportSystemVerilog("Wide", lib);
    expectSameCombinational(machine, new SvSim(exp.files, exp.top), vectorsFor(machine.inputs, 150, 21), "Wide");
  });

  it("is deterministic: two exports give the same files", () => {
    expect(exportOk("Down4").files).toEqual(exportOk("Down4").files);
  });

  it("exports a chip given as source text or as a parsed chip, without a library entry", () => {
    const source = "CHIP Inv { IN a; OUT out; PARTS: Not(in=a, out=out); }";
    const fromText = exportSystemVerilog(source, libraryWith());
    expect(fromText.files.map(f => f.path)).toEqual(["Nand.sv", "DFF.sv", "Not.sv", "Inv.sv"]);
    const fromChip = exportSystemVerilog(parseChip(source).chip!, libraryWith());
    expect(fromChip.files).toEqual(fromText.files);
  });

  it("keeps names legal: pins, nets and chips whose names are SystemVerilog keywords get a trailing underscore", () => {
    const kw = "CHIP Kw { IN input, wire; OUT output, reg; PARTS: And(a=input, b=wire, out=always); Not(in=always, out=output); Or(a=input, b=wire, out=reg); }";
    const exp = exportOk("Kw", { Kw: kw });
    const text = fileText(exp, "Kw.sv");
    expect(text).toContain("module Kw (\n  input  wire input_,\n  input  wire wire_,\n  output wire output_,\n  output wire reg_\n);");
    expect(text).toContain("  wire always_;");
    expect(text).toContain("  And u0 (.a(input_), .b(wire_), .out(always_));");
    const lib = libraryWith({ Kw: kw });
    const machine = Machine.build(kw, lib).machine!;
    expectSameCombinational(machine, new SvSim(exp.files, exp.top), vectorsFor(machine.inputs, 4, 1), "Kw");

    const named = { module: "CHIP module { IN a; OUT out; PARTS: Not(in=a, out=out); }", Top: "CHIP Top { IN a; OUT out; PARTS: module(a=a, out=out); }" };
    const second = exportSystemVerilog("Top", libraryWith(named));
    expect(second.diagnostics.filter(d => d.severity === "error")).toEqual([]);
    expect(second.files.map(f => f.path)).toEqual(["Nand.sv", "DFF.sv", "Not.sv", "module_.sv", "Top.sv"]);
    expect(fileText(second, "Top.sv")).toContain("module_ u0 (.a(a), .out(out));");
    expect(fileText(second, "module_.sv")).toContain("module module_ (");
  });
});

// ---- the exported designs behave like the HDL machine -------------------------------------------------------
/** A faulty chip and its export give the same (wrong) answers. */
function expectSameFaulty(name: string, source: string, lib: ReturnType<typeof makeLibrary>): void {
  const machine = Machine.build(source, lib).machine!;
  const exp = exportSystemVerilog(name, lib);
  expect(exp.diagnostics.filter(d => d.severity === "error")).toEqual([]);
  expectSameCombinational(machine, new SvSim(exp.files, exp.top), vectorsFor(machine.inputs, 80, 9), `faulty ${name}`);
}

/** A clocked chip and its export step through the same states. */
function expectSameSequential(name: string, source: string, lib: ReturnType<typeof makeLibrary>): void {
  const exp = exportOk(name, {}, lib);
  const machine = Machine.build(source, lib).machine!;
  const sim = new SvSim(exp.files, exp.top);
  const next = lcg(name.length * 7919);
  for (let cycle = 0; cycle < 60; cycle++) {
    for (const pin of machine.inputs) {
      const value = (next() >>> 20) % 2 ** pin.width;
      machine.set(pin.name, value); sim.set(pin.name, value);
    }
    machine.step(); sim.step(exp.clockPort);
    for (const out of machine.outputs) expect(sim.get(out.name), `${name} cycle ${cycle} ${out.name}`).toBe(machine.get(out.name));
  }
}

describeWithSolutions("exported course solutions compute what the HDL machine computes", () => {
  for (const name of ["Not", "And", "Or", "Xor", "Mux", "DMux", "HalfAdder", "FullAdder", "Add4"]) {
    it(`${name}: same outputs for the same inputs`, () => {
      const exp = exportOk(name, {}, solutionsWith());
      const machine = Machine.build(F.FIXTURE_LIBRARY[name], solutionsWith()).machine!;
      expectSameCombinational(machine, new SvSim(exp.files, exp.top), vectorsFor(machine.inputs, 100, 5), name);
    });
  }

  it("a faulty chip is exported as the faulty chip it is (the export does not repair it)", () => {
    const pairs: [string, string][] = [
      ["Not", F.NOT_STUCK_AT_ONE], ["And", F.AND_WITHOUT_INVERTER], ["Xor", F.XOR_IS_OR], ["Mux", F.MUX_IGNORES_SEL],
      ["Mux", F.MUX_SWAPPED], ["HalfAdder", F.HALF_ADDER_CARRY_IS_SUM], ["Add4", F.ADD4_BIT2_IGNORES_CARRY], ["Add4", F.ADD4_SWAPPED_SUM_BITS],
    ];
    for (const [name, source] of pairs) expectSameFaulty(name, source, solutionsWith({ [name]: source }));
  });

  it("a sequential chip steps through the same states: Bit, Register4, Counter4 (seeded-random inputs)", () => {
    for (const name of ["Bit", "Register4", "Counter4"]) expectSameSequential(name, F.FIXTURE_LIBRARY[name], solutionsWith());
  });
});

describe("exported designs compute what the HDL machine computes", () => {
  for (const name of ["Imply", "Guard", "Order", "TakeBit", "Sub4"]) {
    it(`${name}: same outputs for the same inputs`, () => {
      const exp = exportOk(name);
      const machine = Machine.build(C.TEST_CHIPS[name], libraryWith()).machine!;
      expectSameCombinational(machine, new SvSim(exp.files, exp.top), vectorsFor(machine.inputs, 100, 5), name);
    });
  }

  it("a faulty chip is exported as the faulty chip it is (the export does not repair it)", () => {
    const pairs: [string, string][] = [
      ["Imply", C.IMPLY_STUCK_AT_ONE], ["Imply", C.IMPLY_INVERTED], ["Imply", C.IMPLY_BACKWARDS], ["Guard", C.GUARD_IGNORES_EN],
      ["Order", C.ORDER_UNDER_IS_OVER], ["Sub4", C.SUB4_BIT2_IGNORES_BORROW], ["Sub4", C.SUB4_SWAPPED_BITS],
    ];
    for (const [name, source] of pairs) expectSameFaulty(name, source, libraryWith({ [name]: source }));
  });

  it("a sequential chip steps through the same states: Sticky, Delay4, Down4, ShiftRegister4, Toggle (seeded-random inputs)", () => {
    for (const name of ["Sticky", "Delay4", "Down4", "ShiftRegister4", "Toggle"]) expectSameSequential(name, C.TEST_CHIPS[name], libraryWith());
  });

  it("mutation check: the comparison catches a corrupted Nand module and a corrupted ALU template", () => {
    const differs = (machine: Machine, sim: SvSim, vectors: Record<string, number>[]): boolean => vectors.some(v => {
      for (const [pin, value] of Object.entries(v)) { machine.set(pin, value); sim.set(pin, value); }
      machine.eval();
      return machine.outputs.some(out => sim.get(out.name) !== machine.get(out.name));
    });
    const sub4 = exportOk("Sub4");
    const machine = Machine.build(C.SUB4, libraryWith()).machine!;
    const vectors = vectorsFor(machine.inputs, 60, 3);
    expect(differs(machine, new SvSim(sub4.files, sub4.top), vectors)).toBe(false);
    const noInversion = sub4.files.map(f => (f.path === "Nand.sv" ? { ...f, text: f.text.replace("assign out = ~(a & b);", "assign out = (a & b);") } : f));
    expect(noInversion[0].text).not.toBe(sub4.files[0].text);
    expect(differs(machine, new SvSim(noInversion, sub4.top), vectors)).toBe(true);

    const alu = getBuiltin("ALU")!;
    const source = wrapperSource(alu);
    const lib = makeLibrary({ learner: { Wrap: source } });
    const exp = exportSystemVerilog("Wrap", lib);
    const aluMachine = Machine.build(source, lib).machine!;
    const aluVectors = vectorsFor(aluMachine.inputs, 120, 4);
    expect(differs(aluMachine, new SvSim(exp.files, exp.top), aluVectors)).toBe(false);
    const orInstead = exp.files.map(f => (f.path === "ALU.sv" ? { ...f, text: f.text.replace("x2 + y2", "x2 | y2") } : f));
    expect(orInstead.find(f => f.path === "ALU.sv")!.text).not.toBe(exp.files.find(f => f.path === "ALU.sv")!.text);
    expect(differs(aluMachine, new SvSim(orInstead, exp.top), aluVectors)).toBe(true);
  });

  it("a counter reaches 0 and wraps in the exported design too", () => {
    const exp = exportOk("Down4");
    const sim = new SvSim(exp.files, exp.top);
    const seen: number[] = [];
    for (let i = 0; i < 18; i++) { sim.step("clk"); seen.push(sim.get("out")); }
    expect(seen).toEqual([15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0, 15, 14]);
  });
});

// ---- reference chips expanded from the template table ------------------------------------------------------
describe("reference chips in an export (RTL templates)", () => {
  const combinational = REFERENCE_CHIPS.filter(c => !c.clocked);

  it("has a template for every combinational reference chip and for nothing else", () => {
    expect(Object.keys(SV_COMBINATIONAL_TEMPLATES).sort()).toEqual(combinational.map(c => c.name).sort());
  });

  for (const chip of combinational) {
    it(`${chip.name}: the template computes what the TypeScript chip computes`, () => {
      const source = wrapperSource(chip);
      const lib = makeLibrary({ learner: { Wrap: source } });
      const exp = exportSystemVerilog("Wrap", lib);
      expect(exp.diagnostics.filter(d => d.severity === "error")).toEqual([]);
      expect(exp.files.map(f => f.path)).toEqual(["Nand.sv", "DFF.sv", `${chip.name}.sv`, "Wrap.sv"]);
      const machine = Machine.build(source, lib).machine!;
      expectSameCombinational(machine, new SvSim(exp.files, exp.top), vectorsFor(machine.inputs, 250, chip.name.length), chip.name);
    });
  }

  it("the ALU template follows the control bits for all 64 settings", () => {
    const chip = getBuiltin("ALU")!;
    const source = wrapperSource(chip);
    const lib = makeLibrary({ learner: { Wrap: source } });
    const exp = exportSystemVerilog("Wrap", lib);
    const machine = Machine.build(source, lib).machine!;
    const sim = new SvSim(exp.files, exp.top);
    const next = lcg(77);
    const vectors: Record<string, number>[] = [];
    for (let code = 0; code < 64; code++) {
      for (const [x, y] of [[0, 0], [0xffff, 1], [0x7fff, 0x8000], [next() >>> 16, next() >>> 16]]) {
        vectors.push({ x, y, zx: (code >> 5) & 1, nx: (code >> 4) & 1, zy: (code >> 3) & 1, ny: (code >> 2) & 1, f: (code >> 1) & 1, no: code & 1 });
      }
    }
    expectSameCombinational(machine, sim, vectors, "ALU");
  });

  it("the module of a reference chip has the chip's pins, widths and a one-line description", () => {
    const exp = exportSystemVerilog("Wrap", makeLibrary({ learner: { Wrap: wrapperSource(getBuiltin("Mux4Way16")!) } }));
    const text = fileText(exp, "Mux4Way16.sv");
    expect(text).toContain("// Generated by NanoMuck: reference chip Mux4Way16 as RTL. Selects one of 4 16-bit inputs");
    expect(text).toContain("module Mux4Way16 (\n  input  wire [15:0] a,\n  input  wire [15:0] b,\n  input  wire [15:0] c,\n  input  wire [15:0] d,\n  input  wire [1:0] sel,\n  output wire [15:0] out\n);");
  });

  it("a learner chip of the same name replaces the reference chip, and then no template is needed", () => {
    const mine = "CHIP And { IN a, b; OUT out; PARTS: Nand(a=a, b=b, out=out); }"; // not a right And, and still the learner's own
    const exp = exportSystemVerilog("Top", makeLibrary({ learner: { And: mine, Top: "CHIP Top { IN a, b; OUT out; PARTS: And(a=a, b=b, out=out); }" } }));
    expect(exp.files.map(f => f.path)).toEqual(["Nand.sv", "DFF.sv", "And.sv", "Top.sv"]);
    expect(fileText(exp, "And.sv")).toContain("Generated by NanoMuck from the chip And.");
  });
});

// ---- refusals ---------------------------------------------------------------------------------------------------
describe("exportSystemVerilog: errors come back as diagnostics, with no files", () => {
  it("refuses the reference chips that keep state, naming the part and what to build instead", () => {
    const clocked = REFERENCE_CHIPS.filter(c => c.clocked);
    expect(clocked.map(c => c.name)).toEqual(["Bit", "Register", "RAM8", "RAM64", "RAM512", "RAM4K", "RAM16K", "PC"]);
    for (const chip of clocked) {
      const source = wrapperSource(chip);
      const exp = exportSystemVerilog("Wrap", makeLibrary({ learner: { Wrap: source } }));
      expect(exp.files, chip.name).toEqual([]);
      expect(exp.diagnostics, chip.name).toHaveLength(1);
      const column = source.indexOf(`${chip.name}(`) + 1;
      expect(exp.diagnostics[0]).toMatchObject({
        severity: "error", code: "export.clocked-builtin", chip: "Wrap", line: 1, column, endLine: 1, endColumn: column + chip.name.length,
        message: `The reference chip ${chip.name} keeps state, and the SystemVerilog export does not expand reference memory chips.`,
        hint: `Build ${chip.name} yourself from DFF (a chip you finished earlier in the course can be used here), then export again.`,
      });
    }
  });

  it("refuses a reference chip that has no template", () => {
    registerBuiltin({
      name: "TestNoTemplate", clocked: false, inputs: [bit("a")], outputs: [bit("out")],
      doc: { summary: "A chip the export has never heard of.", pins: {} }, create: () => ({ eval: v => ({ out: v.a }) }),
    });
    const exp = exportSystemVerilog("Wrap", makeLibrary({ learner: { Wrap: "CHIP Wrap { IN a; OUT out; PARTS: TestNoTemplate(a=a, out=out); }" } }));
    expect(exp.files).toEqual([]);
    expect(exp.diagnostics[0]).toMatchObject({ code: "export.unsupported-builtin", message: "The reference chip TestNoTemplate has no SystemVerilog template, so it cannot be exported." });
    expect(exp.diagnostics[0].hint).toContain("Only Not, And, Or, Xor, Mux, DMux");
    expect(exp.diagnostics[0].hint).toContain("Replace TestNoTemplate with chips you built.");
  });

  it("refuses to export a reference chip itself, an unknown name, and a chip with errors", () => {
    const reference = exportSystemVerilog("Mux", makeLibrary({}));
    expect(reference.files).toEqual([]);
    expect(reference.diagnostics[0]).toMatchObject({ code: "export.reference-top", message: "Mux is a reference chip, not one you built, so there is nothing of yours to export.", hint: "Build the chip from Nand (and DFF) and export that." });

    const unknown = exportSystemVerilog("Nope", libraryWith());
    expect(unknown.diagnostics[0]).toMatchObject({ code: "export.unknown-chip", message: 'There is no chip called "Nope" to export.', hint: "Export a chip that is in your library." });

    const broken = exportSystemVerilog("Broken", makeLibrary({ learner: { Broken: "CHIP Broken { IN a; OUT out; PARTS: Not(in=a out=out); }" } }));
    expect(broken.files).toEqual([]);
    expect(broken.diagnostics.length).toBeGreaterThan(0);
    expect(broken.diagnostics[0].code).toMatch(/^parse\./);
  });

  it("reports mistakes found while elaborating: a combinational loop, an unknown part, a part with errors", () => {
    const loop = exportSystemVerilog("Loop", makeLibrary({ learner: { Loop: "CHIP Loop { IN a; OUT out; PARTS: Nand(a=a, b=out, out=out); }" } }));
    expect(loop.files).toEqual([]);
    expect(loop.diagnostics.map(d => d.code)).toContain("elab.comb-loop");
    const unknown = exportSystemVerilog("Top", makeLibrary({ learner: { Top: "CHIP Top { IN a; OUT out; PARTS: Nope(in=a, out=out); }" } }));
    expect(unknown.diagnostics.map(d => d.code)).toContain("elab.unknown-chip");
    const nested = exportSystemVerilog("Top", makeLibrary({ learner: {
      Top: "CHIP Top { IN a; OUT out; PARTS: Mid(a=a, out=out); }", Mid: "CHIP Mid { IN a; OUT out; PARTS: Nope(in=a, out=out); }",
    } }));
    expect(nested.files).toEqual([]);
    expect(nested.diagnostics.some(d => d.severity === "error")).toBe(true);
  });

  it("honours the source size cap when the top is given as text", () => {
    const exp = exportSystemVerilog("CHIP Inv { IN a; OUT out; PARTS: Not(in=a, out=out); }", libraryWith(), { maxSourceChars: 10 });
    expect(exp.files).toEqual([]);
    expect(exp.diagnostics[0].code).toBe("parse.too-large");
  });
});

// ---- testbench text -------------------------------------------------------------------------------------------------
const NOT_TABLE = tableFromOracle({ inputs: [bit("in")], outputs: [bit("out")], mode: "exhaustive", oracle: v => ({ out: 1 - v.in }) });
function add4Table(count = 64): VectorTable {
  return tableFromOracle({
    inputs: [bus("a", 4), bus("b", 4), bit("cin")], outputs: [bus("out", 4), bit("cout")], mode: "seeded-random", count, seed: 5,
    oracle: v => { const t = v.a + v.b + v.cin; return { out: t % 16, cout: t >= 16 ? 1 : 0 }; },
  });
}

describe("generateTestbench: text", () => {
  it("writes a small combinational bench exactly as derived by hand", () => {
    const tb = generateTestbench(NOT_TABLE, "Not");
    expect(tb).toMatchObject({ path: "tb_Not.sv", module: "tb_Not", vectors: 2, diagnostics: [] });
    expect(tb.text).toBe([
      "// Self-checking testbench generated by NanoMuck for the chip Not.",
      "// 2 vectors. Exhaustive: all 2 combinations of the 1 input bit are checked.",
      "// Delays are used only here, to let signals settle and to toggle the clock; run with a simulator that supports them",
      "// (for example Icarus Verilog, or Verilator with --timing).",
      "/* verilator lint_off UNUSEDSIGNAL */",
      "module tb_Not;",
      "  logic in;",
      "  wire out;",
      "  Not dut (.in(in), .out(out));",
      "",
      "  initial begin",
      '    $dumpfile("Not.vcd");',
      "    $dumpvars(0, tb_Not);",
      "    in = 1'b0;",
      "    #1;",
      "    // row 1 (eval)",
      "    in = 1'b0;",
      "    #1;",
      "    if (out !== 1'b1) begin",
      '      $display("FAIL: Not row 1: out is %b but %b was expected", out, 1\'b1);',
      '      $fatal(1, "Not: output out is wrong in row 1");',
      "    end",
      "    // row 2 (eval)",
      "    in = 1'b1;",
      "    #1;",
      "    if (out !== 1'b0) begin",
      '      $display("FAIL: Not row 2: out is %b but %b was expected", out, 1\'b0);',
      '      $fatal(1, "Not: output out is wrong in row 2");',
      "    end",
      '    $display("PASS: Not 2 vectors");',
      "    $finish;",
      "  end",
      "endmodule",
      "",
    ].join("\n"));
  });

  it("checks every expected output of every row with !==, calls $fatal, prints PASS with the vector count and dumps a VCD", () => {
    const table = add4Table(40);
    const tb = generateTestbench(table, "Add4");
    expect(tb.vectors).toBe(40);
    expect(tb.text).toContain("module tb_Add4;");
    expect(tb.text).toContain("  logic [3:0] a;");
    expect(tb.text).toContain("  wire [3:0] out;");
    expect(tb.text).toContain("  Add4 dut (.a(a), .b(b), .cin(cin), .out(out), .cout(cout));");
    expect(tb.text).toContain('$dumpfile("Add4.vcd");');
    expect(tb.text).toContain("$dumpvars(0, tb_Add4);");
    expect(tb.text).toContain('$display("PASS: Add4 40 vectors");');
    expect((tb.text.match(/ !== /g) ?? []).length).toBe(40 * 2);                   // two outputs per row
    expect((tb.text.match(/\$fatal\(1, /g) ?? []).length).toBe(40 * 2);
    expect((tb.text.match(/^    \/\/ row \d+/gm) ?? []).length).toBe(40);
    expect(tb.text).toContain("Seeded random: 40 vectors (seed 5)");               // the coverage statement is in the header
    expect(tb.text).not.toMatch(/\bclk\b/);                                        // a combinational bench has no clock
  });

  it("starts every input at 0 and gives each row its set statements before the checks", () => {
    const table: VectorTable = { inputs: [bus("a", 4), bit("c")], outputs: [bit("o")], clocked: false, coverage: "directed", rows: [{ set: { a: 9, c: 1 }, expect: { o: 1 }, note: "nine" }, { set: { c: 0 }, expect: { o: 0 } }] };
    const text = generateTestbench(table, "T").text;
    expect(text).toContain("    a = 4'h0;\n    c = 1'b0;\n    #1;\n    // row 1: nine (eval)\n    a = 4'h9;\n    c = 1'b1;\n    #1;\n    if (o !== 1'b1) begin");
    expect(text).toContain('"FAIL: T row 1 (nine): o is %b but %b was expected"');
    expect(text).toContain("    // row 2 (eval)\n    c = 1'b0;\n    #1;\n    if (o !== 1'b0) begin");
  });

  it("clocked rows: a step toggles the clock around the check; tick checks before the edge and tock after it", () => {
    const stepTable: VectorTable = { inputs: [bit("d")], outputs: [bit("q")], clocked: true, coverage: "directed", rows: [{ set: { d: 1 }, expect: { q: 1 } }] };
    const stepText = generateTestbench(stepTable, "Reg1").text;
    expect(stepText).toContain("  logic clk;");
    expect(stepText).toContain("  Reg1 dut (.clk(clk), .d(d), .q(q));");
    expect(stepText).toContain("    clk = 1'b0;\n    #1;\n    // row 1 (step)\n    d = 1'b1;\n    #1;\n    clk = 1'b1;\n    #1;\n    clk = 1'b0;\n    #1;\n    if (q !== 1'b1) begin");

    const halves: VectorTable = { inputs: [], outputs: [bit("out")], clocked: true, coverage: "directed", rows: [
      { set: {}, step: "tick", expect: { out: 0 } }, { set: {}, step: "tock", expect: { out: 1 } },
    ] };
    const halfText = generateTestbench(halves, "Toggle").text;
    expect(halfText).toContain("    // row 1 (tick)\n    #1;\n    if (out !== 1'b0) begin");
    expect(halfText).toContain("    clk = 1'b1;\n    #1;\n    // row 2 (tock)\n    clk = 1'b0;\n    #1;\n    if (out !== 1'b1) begin");
  });

  it("uses the clock port it is told, avoids a clash with a table pin, and legal names for keyword pins", () => {
    const table: VectorTable = { inputs: [bit("clk"), bit("input")], outputs: [bit("q")], clocked: true, coverage: "directed", rows: [{ set: { clk: 1, input: 1 }, expect: { q: 1 } }] };
    const tb = generateTestbench(table, "Holder", { clockPort: "sb_clk" });
    expect(tb.diagnostics).toEqual([]);
    expect(tb.text).toContain("  logic clk;\n  logic input_;\n  wire q;\n  logic sb_clk;");
    expect(tb.text).toContain("Holder dut (.sb_clk(sb_clk), .clk(clk), .input_(input_), .q(q));");
    const clash = generateTestbench(table, "Holder");
    expect(clash.text).toBe("");
    expect(clash.diagnostics[0]).toMatchObject({ severity: "error", code: "bench.clock-port-conflict" });
    expect(clash.diagnostics[0].message).toBe('The clock port "clk" has the same name as a pin of the table.');
    expect(clash.diagnostics[0].hint).toContain("clockPort that exportSystemVerilog returned");
  });

  it("makes names and notes safe: the VCD file name, quotes and percent signs in notes, a chip named like a keyword", () => {
    const table: VectorTable = { inputs: [bit("a")], outputs: [bit("o")], clocked: false, coverage: "directed", rows: [{ set: { a: 1 }, expect: { o: 1 }, note: 'say "hi" 100%\nnext' }] };
    const tb = generateTestbench(table, "module", { dumpFile: "my wave/file" });
    expect(tb.text).toContain('$dumpfile("my_wave_file.vcd");');
    expect(tb.text).toContain("module_ dut (.a(a), .o(o));");
    expect(tb.text).toContain("module tb_module_;");
    expect(tb.module).toBe("tb_module_");
    expect(tb.text).toContain("// row 1: say \"hi\" 100% next (eval)");           // comment lines may keep quotes; one line only
    expect(tb.text).toContain('"FAIL: module_ row 1 (say  hi  100  next): o is %b but %b was expected"');
    expect(tb.text).toContain('$display("PASS: module 1 vectors");');
  });

  it("refuses a table it cannot turn into a synchronous bench, saying why", () => {
    const empty = generateTestbench({ inputs: [bit("a")], outputs: [bit("o")], clocked: false, coverage: "directed", rows: [] }, "T");
    expect(empty.text).toBe("");
    expect(empty.vectors).toBe(0);
    expect(empty.diagnostics[0]).toMatchObject({ code: "bench.empty", message: "The table has no rows, so there is nothing to check." });

    const big = generateTestbench(NOT_TABLE, "Not", { maxRows: 1 });
    expect(big.diagnostics[0]).toMatchObject({ code: "bench.too-large", message: "The table has 2 rows, which is over the limit of 1 for a generated testbench." });
    expect(big.diagnostics[0].hint).toContain("seeded-random vectors with a count of a few hundred");

    const half: VectorTable = { inputs: [bit("d")], outputs: [bit("q")], clocked: true, coverage: "directed", rows: [
      { set: { d: 1 }, step: "step", expect: { q: 1 } }, { set: {}, step: "tick", expect: { q: 1 } }, { set: {}, step: "eval", expect: { q: 1 } },
    ] };
    const refused = generateTestbench(half, "Reg1");
    expect(refused.text).toBe("");
    expect(refused.diagnostics[0]).toMatchObject({ code: "bench.half-cycle", message: "Row 2 is a tick that is not followed by a tock, so outputs would be checked in the middle of a cycle." });
    // A tick as the very last row is refused as well.
    expect(generateTestbench({ ...half, rows: [{ set: {}, step: "tick", expect: { q: 0 } }] }, "Reg1").diagnostics[0].code).toBe("bench.half-cycle");
  });

  it("is deterministic: the same table gives the same bench", () => {
    expect(generateTestbench(add4Table(), "Add4").text).toBe(generateTestbench(add4Table(), "Add4").text);
  });
});

// ---- running the generated testbench against the exported design ----------------------------------------------------------
describe("generateTestbench: executed against the exported design", () => {
  /** Run the bench of a table against the export of `source` (a chip called `name`). */
  function runBenchFor(name: string, source: string, table: VectorTable, withChips = libraryWith): { passed: boolean; failure?: { row: number; signal: string }; pass?: string } {
    const lib = withChips({ [name]: source });
    const exp = exportSystemVerilog(name, lib);
    expect(exp.diagnostics.filter(d => d.severity === "error"), name).toEqual([]);
    const tb = generateTestbench(table, name, { clockPort: exp.clockPort });
    expect(tb.diagnostics).toEqual([]);
    return runBench(new SvSim(exp.files, exp.top), tb.text);
  }
  function vectorsOutcome(name: string, source: string, table: VectorTable, withChips = libraryWith) {
    const machine = Machine.build(source, withChips({ [name]: source })).machine!;
    return runVectors(machine, table, { maxFailures: 1 });
  }
  /** The bench fails, at the row and output where the HDL vector runner first fails. */
  function expectSameFailure(name: string, source: string, table: VectorTable, withChips = libraryWith): void {
    const run = runBenchFor(name, source, table, withChips);
    const vectors = vectorsOutcome(name, source, table, withChips);
    expect(vectors.passed, `${name}: vector runner`).toBe(false);
    expect(run.passed, `${name}: bench`).toBe(false);
    expect(run.pass).toBeUndefined();
    expect(run.failure, name).toEqual({ row: vectors.failures[0].index + 1, signal: vectors.failures[0].mismatches[0].pin });
  }
  const gateTable = (pins: [PinSpec[], PinSpec[]], oracle: (v: Record<string, number>) => Record<string, number>): VectorTable =>
    tableFromOracle({ inputs: pins[0], outputs: pins[1], mode: "exhaustive", oracle });
  const TABLES: Record<string, VectorTable> = {
    Imply: gateTable([[bit("a"), bit("b")], [bit("out")]], v => ({ out: v.a > v.b ? 0 : 1 })),
    Guard: gateTable([[bit("a"), bit("b"), bit("en")], [bit("out")]], v => ({ out: v.en === 1 ? v.a * v.b : v.a })),
    Order: gateTable([[bit("a"), bit("b")], [bit("over"), bit("under")]], v => ({ over: v.a > v.b ? 1 : 0, under: v.a < v.b ? 1 : 0 })),
    Sub4: tableFromOracle({
      inputs: [bus("a", 4), bus("b", 4), bit("bin")], outputs: [bus("out", 4), bit("bout")], mode: "seeded-random", count: 48, seed: 5,
      oracle: v => { const left = v.a - v.b - v.bin; return { out: (left + 32) % 16, bout: left < 0 ? 1 : 0 }; },
    }),
  };
  const SOLUTION_TABLES: Record<string, VectorTable> = {
    Not: NOT_TABLE,
    And: gateTable([[bit("a"), bit("b")], [bit("out")]], v => ({ out: v.a * v.b })),
    Xor: gateTable([[bit("a"), bit("b")], [bit("out")]], v => ({ out: (v.a + v.b) % 2 })),
    Mux: gateTable([[bit("a"), bit("b"), bit("sel")], [bit("out")]], v => ({ out: v.sel === 1 ? v.b : v.a })),
    HalfAdder: gateTable([[bit("a"), bit("b")], [bit("sum"), bit("carry")]], v => ({ sum: (v.a + v.b) % 2, carry: v.a + v.b >= 2 ? 1 : 0 })),
    Add4: add4Table(48),
  };

  it("passes for every correct chip, and prints the PASS line with the number of vectors", () => {
    for (const [name, table] of Object.entries(TABLES)) {
      const run = runBenchFor(name, C.TEST_CHIPS[name], table);
      expect(run.passed, name).toBe(true);
      expect(run.pass).toBe(`PASS: ${name} ${table.rows.length} vectors`);
    }
  });

  it("fails for every faulty chip, at the row and output where the HDL vector runner first fails", () => {
    const faulty: [string, string][] = [
      ["Imply", C.IMPLY_STUCK_AT_ONE], ["Imply", C.IMPLY_INVERTED], ["Imply", C.IMPLY_BACKWARDS], ["Guard", C.GUARD_IGNORES_EN],
      ["Order", C.ORDER_UNDER_IS_OVER], ["Sub4", C.SUB4_BIT2_IGNORES_BORROW], ["Sub4", C.SUB4_SWAPPED_BITS],
    ];
    for (const [name, source] of faulty) expectSameFailure(name, source, TABLES[name]);
  });

  it("clocked tables: pass for Sticky, Down4 and ShiftRegister4; fail where the vector runner fails for faulty ones", () => {
    let stored = 0;
    const stickyTable = tableFromOracle({
      inputs: [bit("set"), bit("clear")], outputs: [bit("out")], mode: "directed", clocked: true,
      vectors: [[1, 0], [0, 0], [0, 1], [0, 0], [1, 0], [0, 1]].map(([set, clear]) => ({ set, clear })),
      oracle: v => { stored = v.clear === 1 ? 0 : v.set === 1 ? 1 : stored; return { out: stored }; },
    });
    expect(runBenchFor("Sticky", C.STICKY, stickyTable).passed).toBe(true);
    for (const source of [C.STICKY_ONE_CYCLE_LATE, C.STICKY_NEVER_SETS]) expectSameFailure("Sticky", source, stickyTable);

    let count = 0;
    const counterTable = tableFromOracle({
      inputs: [bit("restart")], outputs: [bus("out", 4)], mode: "directed", clocked: true,
      vectors: [0, 0, 0, 1, 0, 0, 0].map(restart => ({ restart })),
      oracle: v => { count = v.restart === 1 ? 0 : (count + 15) % 16; return { out: count }; },
    });
    expect(runBenchFor("Down4", C.DOWN4, counterTable).passed).toBe(true);
    const faultyRun = runBenchFor("Down4", C.DOWN4_IGNORES_RESTART, counterTable);
    expect(faultyRun.passed).toBe(false);
    expect(faultyRun.failure).toEqual({ row: 4, signal: "out" });                     // the row with restart = 1
    expect(vectorsOutcome("Down4", C.DOWN4_IGNORES_RESTART, counterTable).failures[0].index).toBe(3);

    const stream = [1, 0, 1, 1, 0, 0, 1];
    const shiftTable: VectorTable = {
      inputs: [bit("in")], outputs: [bus("out", 4)], clocked: true, coverage: "directed",
      rows: stream.map((value, i) => {
        let bits = 0;                                    // out[k] is the input from k steps ago
        for (let k = 0; k < 4; k++) if (i - k >= 0 && stream[i - k] === 1) bits += 2 ** k;
        return { set: { in: value }, expect: { out: bits } };
      }),
    };
    expect(runBenchFor("ShiftRegister4", C.SHIFT_REGISTER4, shiftTable).passed).toBe(true);
  });

  describeWithSolutions("with the course solutions", () => {
    it("passes for every correct chip, and prints the PASS line with the number of vectors", () => {
      for (const [name, table] of Object.entries(SOLUTION_TABLES)) {
        const run = runBenchFor(name, F.FIXTURE_LIBRARY[name], table, solutionsWith);
        expect(run.passed, name).toBe(true);
        expect(run.pass).toBe(`PASS: ${name} ${table.rows.length} vectors`);
      }
    });

    it("fails for every faulty chip, at the row and output where the HDL vector runner first fails", () => {
      const faulty: [string, string][] = [
        ["Not", F.NOT_STUCK_AT_ONE], ["And", F.AND_WITHOUT_INVERTER], ["Xor", F.XOR_IS_OR], ["Mux", F.MUX_IGNORES_SEL], ["Mux", F.MUX_SWAPPED],
        ["HalfAdder", F.HALF_ADDER_CARRY_IS_SUM], ["Add4", F.ADD4_BIT2_IGNORES_CARRY], ["Add4", F.ADD4_SWAPPED_SUM_BITS],
      ];
      for (const [name, source] of faulty) expectSameFailure(name, source, SOLUTION_TABLES[name], solutionsWith);
    });

    it("clocked tables: pass for Bit and Counter4; fail where the vector runner fails for faulty ones", () => {
      let stored = 0;
      const bitTable = tableFromOracle({
        inputs: [bit("in"), bit("load")], outputs: [bit("out")], mode: "directed", clocked: true,
        vectors: [[1, 1], [0, 1], [0, 0], [1, 0], [1, 1], [0, 0]].map(([i, l]) => ({ in: i, load: l })),
        oracle: v => { if (v.load === 1) stored = v.in; return { out: stored }; },
      });
      expect(runBenchFor("Bit", F.BIT, bitTable, solutionsWith).passed).toBe(true);
      for (const source of [F.BIT_ONE_CYCLE_LATE, F.BIT_NEVER_LOADS]) expectSameFailure("Bit", source, bitTable, solutionsWith);

      let count = 0;
      const counterTable = tableFromOracle({
        inputs: [bit("reset")], outputs: [bus("out", 4)], mode: "directed", clocked: true,
        vectors: [0, 0, 0, 1, 0, 0, 0].map(reset => ({ reset })),
        oracle: v => { count = v.reset === 1 ? 0 : (count + 1) % 16; return { out: count }; },
      });
      expect(runBenchFor("Counter4", F.COUNTER4, counterTable, solutionsWith).passed).toBe(true);
      const noReset = F.COUNTER4.replace("Not(in=reset, out=run);", "Not(in=false, out=run);");
      const faultyRun = runBenchFor("Counter4", noReset, counterTable, solutionsWith);
      expect(faultyRun.passed).toBe(false);
      expect(faultyRun.failure).toEqual({ row: 4, signal: "out" });                     // the row with reset = 1
      expect(vectorsOutcome("Counter4", noReset, counterTable, solutionsWith).failures[0].index).toBe(3);
    });
  });

  it("tick and tock rows are checked where the simulator shows them: before the edge, and after it", () => {
    const toggle: VectorTable = { inputs: [], outputs: [bit("out")], clocked: true, coverage: "directed", rows: [
      { set: {}, step: "tick", expect: { out: 0 } }, { set: {}, step: "tock", expect: { out: 1 } },
      { set: {}, step: "tick", expect: { out: 1 } }, { set: {}, step: "tock", expect: { out: 0 } },
      { set: {}, step: "step", expect: { out: 1 } },
    ] };
    expect(runBenchFor("Toggle", C.TOGGLE, toggle).passed).toBe(true);
    const wrong: VectorTable = { ...toggle, rows: [{ set: {}, step: "tick", expect: { out: 1 } }, { set: {}, step: "tock", expect: { out: 1 } }] };
    expect(runBenchFor("Toggle", C.TOGGLE, wrong).failure).toEqual({ row: 1, signal: "out" });
  });

  it("a bench for a chip with a keyword pin and a renamed clock still runs", () => {
    const holder = "CHIP Holder { IN clk, input; OUT q; PARTS: DFF(in=input, out=q); }";
    const table: VectorTable = { inputs: [bit("clk"), bit("input")], outputs: [bit("q")], clocked: true, coverage: "directed", rows: [
      { set: { input: 1 }, expect: { q: 1 } }, { set: { input: 0 }, expect: { q: 0 } }, { set: { input: 1, clk: 1 }, expect: { q: 1 } },
    ] };
    expect(runBenchFor("Holder", holder, table).passed).toBe(true);
  });
});
