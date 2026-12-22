// Reference gates: Not And Or Xor Mux DMux (docs/NAND_COURSE_ARCHITECTURE.md section 3). Pin names
// follow the public Hack platform so a learner can move between NanoMuck and the official tools.
// The descriptions are our own.

import type { BuiltinChip } from "../types";
import { bit, combinational } from "./define";

export const GATE_CHIPS: BuiltinChip[] = [
  combinational({
    name: "Not",
    inputs: [bit("in")], outputs: [bit("out")],
    summary: "Inverts one bit: out is 1 when in is 0, and 0 when in is 1.",
    pins: { in: "The bit to invert.", out: "The inverted bit." },
    compute: v => ({ out: v.in ^ 1 }),
  }),
  combinational({
    name: "And",
    inputs: [bit("a"), bit("b")], outputs: [bit("out")],
    summary: "Out is 1 only when both a and b are 1.",
    pins: { a: "First input.", b: "Second input.", out: "1 when both inputs are 1, otherwise 0." },
    compute: v => ({ out: v.a & v.b }),
  }),
  combinational({
    name: "Or",
    inputs: [bit("a"), bit("b")], outputs: [bit("out")],
    summary: "Out is 1 when at least one of a and b is 1.",
    pins: { a: "First input.", b: "Second input.", out: "0 only when both inputs are 0." },
    compute: v => ({ out: v.a | v.b }),
  }),
  combinational({
    name: "Xor",
    inputs: [bit("a"), bit("b")], outputs: [bit("out")],
    summary: "Out is 1 when a and b differ (exactly one of them is 1).",
    pins: { a: "First input.", b: "Second input.", out: "1 when the inputs are different, 0 when they are equal." },
    compute: v => ({ out: v.a ^ v.b }),
  }),
  combinational({
    name: "Mux",
    inputs: [bit("a"), bit("b"), bit("sel")], outputs: [bit("out")],
    summary: "A selector: out copies a when sel is 0 and copies b when sel is 1.",
    pins: { a: "Chosen when sel is 0.", b: "Chosen when sel is 1.", sel: "Selects which input reaches the output.", out: "The selected input." },
    compute: v => ({ out: v.sel ? v.b : v.a }),
  }),
  combinational({
    name: "DMux",
    inputs: [bit("in"), bit("sel")], outputs: [bit("a"), bit("b")],
    summary: "A distributor: it sends in to output a when sel is 0, or to output b when sel is 1. The other output is 0.",
    pins: { in: "The bit to send.", sel: "Chooses the output that receives it.", a: "Receives in when sel is 0, otherwise 0.", b: "Receives in when sel is 1, otherwise 0." },
    compute: v => ({ a: v.sel ? 0 : v.in, b: v.sel ? v.in : 0 }),
  }),
];
