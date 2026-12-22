// Reference 16-bit and multi-way chips: Not16 And16 Or16 Mux16 Or8Way Mux4Way16 Mux8Way16
// DMux4Way DMux8Way (docs/NAND_COURSE_ARCHITECTURE.md section 3).

import type { BuiltinChip } from "../types";
import { bit, bus, combinational, WORD } from "./define";

const LETTERS8 = ["a", "b", "c", "d", "e", "f", "g", "h"] as const;

function mux16Way(count: 4 | 8): BuiltinChip {
  const letters = LETTERS8.slice(0, count);
  const selBits = count === 4 ? 2 : 3;
  const pins: Record<string, string> = { sel: `Chooses one of the ${count} inputs: 0 picks a, 1 picks b, and so on.`, out: "The chosen 16-bit input." };
  for (const l of letters) pins[l] = `16-bit input number ${letters.indexOf(l)}.`;
  return combinational({
    name: `Mux${count}Way16`,
    inputs: [...letters.map(l => bus(l, 16)), bus("sel", selBits)],
    outputs: [bus("out", 16)],
    summary: `Selects one of ${count} 16-bit inputs: sel = 0 gives a, sel = 1 gives b, and so on up to ${letters[count - 1]}.`,
    pins,
    compute: v => ({ out: v[letters[v.sel] ?? "a"] & WORD }),
  });
}

function dmuxWay(count: 4 | 8): BuiltinChip {
  const letters = LETTERS8.slice(0, count);
  const selBits = count === 4 ? 2 : 3;
  const pins: Record<string, string> = { in: "The bit to send.", sel: `Chooses the output that receives it (0 is a, 1 is b, and so on).` };
  for (const l of letters) pins[l] = `Receives in when sel is ${letters.indexOf(l)}, otherwise 0.`;
  return combinational({
    name: `DMux${count}Way`,
    inputs: [bit("in"), bus("sel", selBits)],
    outputs: letters.map(l => bit(l)),
    summary: `Sends the input bit to exactly one of ${count} outputs, chosen by sel. Every other output is 0.`,
    pins,
    compute: v => {
      const out: Record<string, number> = {};
      letters.forEach((l, i) => { out[l] = v.sel === i ? v.in : 0; });
      return out;
    },
  });
}

export const WIDE_CHIPS: BuiltinChip[] = [
  combinational({
    name: "Not16",
    inputs: [bus("in", 16)], outputs: [bus("out", 16)],
    summary: "Inverts each of the 16 bits independently.",
    pins: { in: "The 16-bit value to invert.", out: "Bit i of out is the opposite of bit i of in." },
    compute: v => ({ out: ~v.in & WORD }),
  }),
  combinational({
    name: "And16",
    inputs: [bus("a", 16), bus("b", 16)], outputs: [bus("out", 16)],
    summary: "Bitwise AND of two 16-bit values: bit i of out is 1 when bit i of both inputs is 1.",
    pins: { a: "First 16-bit input.", b: "Second 16-bit input.", out: "The bitwise AND." },
    compute: v => ({ out: v.a & v.b }),
  }),
  combinational({
    name: "Or16",
    inputs: [bus("a", 16), bus("b", 16)], outputs: [bus("out", 16)],
    summary: "Bitwise OR of two 16-bit values: bit i of out is 1 when bit i of either input is 1.",
    pins: { a: "First 16-bit input.", b: "Second 16-bit input.", out: "The bitwise OR." },
    compute: v => ({ out: v.a | v.b }),
  }),
  combinational({
    name: "Mux16",
    inputs: [bus("a", 16), bus("b", 16), bit("sel")], outputs: [bus("out", 16)],
    summary: "A selector for 16-bit values: out copies a when sel is 0 and b when sel is 1.",
    pins: { a: "Chosen when sel is 0.", b: "Chosen when sel is 1.", sel: "One select bit for the whole bus.", out: "The selected 16-bit input." },
    compute: v => ({ out: v.sel ? v.b : v.a }),
  }),
  combinational({
    name: "Or8Way",
    inputs: [bus("in", 8)], outputs: [bit("out")],
    summary: "Out is 1 when at least one of the eight input bits is 1, and 0 only when all eight are 0.",
    pins: { in: "Eight bits to combine.", out: "The OR of all eight bits." },
    compute: v => ({ out: v.in !== 0 ? 1 : 0 }),
  }),
  mux16Way(4),
  mux16Way(8),
  dmuxWay(4),
  dmuxWay(8),
];
