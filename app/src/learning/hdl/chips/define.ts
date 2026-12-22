// Helpers for writing reference built-ins (docs/NAND_COURSE_ARCHITECTURE.md section 3).

import type { BuiltinChip, BuiltinInstance, PinSpec } from "../types";

export const bit = (name: string): PinSpec => ({ name, width: 1 });
export const bus = (name: string, width: number): PinSpec => ({ name, width });

export interface CombinationalSpec {
  name: string;
  inputs: PinSpec[];
  outputs: PinSpec[];
  summary: string;
  pins: Record<string, string>;
  /** Pure function of the (already width-checked) input values. */
  compute: (v: Record<string, number>) => Record<string, number>;
}

/** A purely combinational chip: every output depends on every input, so `comb` is left out. */
export function combinational(spec: CombinationalSpec): BuiltinChip {
  const { compute } = spec;
  return {
    name: spec.name,
    inputs: spec.inputs,
    outputs: spec.outputs,
    clocked: false,
    doc: { summary: spec.summary, pins: spec.pins },
    create(): BuiltinInstance {
      return { eval: inputs => compute(inputs) };
    },
  };
}

export const WORD = 0xffff;
