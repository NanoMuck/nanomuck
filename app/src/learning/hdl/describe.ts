// A readable description of a chip for panels and tooltips: what it does and what its pins mean.

import "./builtins";
import { elaborateTop } from "./elaborate";
import { PRIMITIVE_NAMES, getBuiltin, isBuiltinChip, resolveLimits, type ChipLibrary, type PinSpec } from "./types";

export interface PinDescription {
  name: string;
  width: number;
  description: string;
}

export interface ChipDescription {
  name: string;
  /** "primitive": Nand or DFF. "reference": a built-in the course ships. "learner": the learner's own chip. */
  kind: "primitive" | "reference" | "learner";
  summary: string;
  inputs: PinDescription[];
  outputs: PinDescription[];
  clocked: boolean;
  /** Each output pin and the input pins it reads without waiting for a clock edge. */
  comb: Record<string, string[]>;
  /** Parts of a learner chip. */
  parts?: number;
}

function describePins(pins: PinSpec[], docs: Record<string, string>, fallback: string): PinDescription[] {
  return pins.map(pin => ({ name: pin.name, width: pin.width, description: docs[pin.name] ?? fallback }));
}

/**
 * Describe a chip by name. Without a library only the registered built-ins are known; with a
 * library the learner's own chips are described too (and a name the learner defined wins or loses
 * against a reference chip exactly as the library says).
 */
export function describeChip(name: string, library?: ChipLibrary): ChipDescription | undefined {
  const ref = library ? library.resolve(name) : getBuiltin(name);
  if (!ref) return undefined;
  if (isBuiltinChip(ref)) {
    const comb: Record<string, string[]> = {};
    for (const out of ref.outputs) comb[out.name] = ref.comb?.[out.name] ?? ref.inputs.map(p => p.name);
    return {
      name: ref.name,
      kind: PRIMITIVE_NAMES.includes(ref.name) ? "primitive" : "reference",
      summary: ref.doc.summary,
      inputs: describePins(ref.inputs, ref.doc.pins, "Input pin."),
      outputs: describePins(ref.outputs, ref.doc.pins, "Output pin."),
      clocked: ref.clocked,
      comb,
      parts: undefined,
    };
  }
  let comb: Record<string, string[]> = {};
  let clocked = false;
  if (library) {
    const elaborated = elaborateTop(ref, library, resolveLimits());
    if (elaborated.chip) { comb = elaborated.chip.comb; clocked = elaborated.chip.clocked; }
  }
  return {
    name: ref.name,
    kind: "learner",
    summary: `Your chip ${ref.name}, made of ${ref.parts.length} part${ref.parts.length === 1 ? "" : "s"}.`,
    inputs: describePins(ref.inputs, {}, "Input pin of your chip."),
    outputs: describePins(ref.outputs, {}, "Output pin of your chip."),
    clocked, comb, parts: ref.parts.length,
  };
}
