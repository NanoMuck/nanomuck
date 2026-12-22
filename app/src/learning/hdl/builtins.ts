// Registers the two primitives and the reference built-ins of docs/NAND_COURSE_ARCHITECTURE.md
// section 3 (everything except the machine chips, which machine/hdlChips.ts registers itself).
// Importing this module is what fills the registry, so library.ts imports it for its side effect.

import { ARITH_CHIPS } from "./chips/arith";
import { bit } from "./chips/define";
import { GATE_CHIPS } from "./chips/gates";
import { MEMORY_CHIPS } from "./chips/memory";
import { WIDE_CHIPS } from "./chips/wide";
import { registerBuiltin, registerPrimitive, type BuiltinChip, type BuiltinInstance } from "./types";

class DffInstance implements BuiltinInstance {
  private value = 0;
  private pending = 0;
  report?: (message: string) => void;
  eval(): Record<string, number> { return { out: this.value }; }
  tick(inputs: Record<string, number>): void { this.pending = inputs.in & 1; }
  tock(): void { this.value = this.pending; }
  reset(): void { this.value = 0; this.pending = 0; }
}

export const NAND_CHIP: BuiltinChip = {
  name: "Nand",
  inputs: [bit("a"), bit("b")],
  outputs: [bit("out")],
  clocked: false,
  doc: {
    summary: "The primitive gate: out is 0 only when both a and b are 1, and 1 otherwise. Every other combinational chip can be built from it.",
    pins: { a: "First input.", b: "Second input.", out: "NOT (a AND b)." },
  },
  create: () => ({ eval: inputs => ({ out: (inputs.a & inputs.b) ^ 1 }) }),
};

export const DFF_CHIP: BuiltinChip = {
  name: "DFF",
  inputs: [bit("in")],
  outputs: [bit("out")],
  clocked: true,
  comb: { out: [] },
  doc: {
    summary: "The primitive memory element, a one-bit delay: after each clock cycle out holds the value that in had at the rising edge. It starts at 0.",
    pins: { in: "The bit to remember for one cycle.", out: "The value in had one cycle ago (0 before the first cycle)." },
  },
  create: () => new DffInstance(),
};

registerPrimitive(NAND_CHIP);
registerPrimitive(DFF_CHIP);

/** The reference built-ins this module registers (primitives excluded), in registration order. */
export const REFERENCE_CHIPS: readonly BuiltinChip[] = [...GATE_CHIPS, ...WIDE_CHIPS, ...ARITH_CHIPS, ...MEMORY_CHIPS];
for (const chip of REFERENCE_CHIPS) registerBuiltin(chip);

export { RamInstance, WordInstance, PcInstance } from "./chips/memory";
