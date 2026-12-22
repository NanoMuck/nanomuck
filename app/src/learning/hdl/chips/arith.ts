// Reference arithmetic chips: HalfAdder FullAdder Add16 Inc16 ALU
// (docs/NAND_COURSE_ARCHITECTURE.md sections 3 and 4). The ALU reuses machine/alu.ts, the single
// source of truth shared with the CPU emulator.

import { alu } from "../../machine/alu";
import type { BuiltinChip } from "../types";
import { bit, bus, combinational, WORD } from "./define";

export const ARITH_CHIPS: BuiltinChip[] = [
  combinational({
    name: "HalfAdder",
    inputs: [bit("a"), bit("b")], outputs: [bit("sum"), bit("carry")],
    summary: "Adds two bits. sum is the low bit of the result and carry is the high bit (1 only when both inputs are 1).",
    pins: { a: "First bit.", b: "Second bit.", sum: "Low bit of a + b.", carry: "High bit of a + b." },
    compute: v => { const t = v.a + v.b; return { sum: t & 1, carry: t >> 1 }; },
  }),
  combinational({
    name: "FullAdder",
    inputs: [bit("a"), bit("b"), bit("c")], outputs: [bit("sum"), bit("carry")],
    summary: "Adds three bits (two operands and an incoming carry). sum is the low bit of the result and carry the high bit.",
    pins: { a: "First bit.", b: "Second bit.", c: "Incoming carry bit.", sum: "Low bit of a + b + c.", carry: "High bit of a + b + c." },
    compute: v => { const t = v.a + v.b + v.c; return { sum: t & 1, carry: t >> 1 }; },
  }),
  combinational({
    name: "Add16",
    inputs: [bus("a", 16), bus("b", 16)], outputs: [bus("out", 16)],
    summary: "Adds two 16-bit numbers. Any carry out of the top bit is dropped, so the result wraps around.",
    pins: { a: "First 16-bit number.", b: "Second 16-bit number.", out: "The low 16 bits of a + b." },
    compute: v => ({ out: (v.a + v.b) & WORD }),
  }),
  combinational({
    name: "Inc16",
    inputs: [bus("in", 16)], outputs: [bus("out", 16)],
    summary: "Adds one to a 16-bit number, wrapping from 65535 back to 0.",
    pins: { in: "The 16-bit number.", out: "in plus 1, modulo 65536." },
    compute: v => ({ out: (v.in + 1) & WORD }),
  }),
  combinational({
    name: "ALU",
    inputs: [bus("x", 16), bus("y", 16), bit("zx"), bit("nx"), bit("zy"), bit("ny"), bit("f"), bit("no")],
    outputs: [bus("out", 16), bit("zr"), bit("ng")],
    summary: "Computes one arithmetic or logic function of x and y, chosen by six control bits applied in order: zx zeroes x, nx inverts x, zy zeroes y, ny inverts y, f picks addition (1) or bitwise AND (0), no inverts the result. zr and ng describe the result.",
    pins: {
      x: "First 16-bit operand.", y: "Second 16-bit operand.",
      zx: "1: replace x by 0 first.", nx: "1: then invert every bit of x.",
      zy: "1: replace y by 0 first.", ny: "1: then invert every bit of y.",
      f: "1: out is x + y (wrapping). 0: out is x AND y.", no: "1: invert every bit of the result.",
      out: "The 16-bit result.", zr: "1 when out is exactly 0.", ng: "1 when out is negative, that is when its top bit is 1.",
    },
    compute: v => {
      const r = alu(v.x, v.y, v.zx, v.nx, v.zy, v.ny, v.f, v.no);
      return { out: r.out, zr: r.zr, ng: r.ng };
    },
  }),
];
