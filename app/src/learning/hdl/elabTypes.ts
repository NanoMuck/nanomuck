// Shapes produced by elaboration (elaborate.ts) and consumed by loop analysis (loops.ts), the
// netlist builder (netlist.ts) and the machine (simulate.ts). An ElabChip is a learner chip whose
// parts, pins and slices were all resolved and checked; it is immutable after construction.

import type { BuiltinChip, Binding, ChipDef, PartDef, PinSpec } from "./types";

export interface ElabNet {
  name: string;
  width: number;
  /** "in" and "out" are the chip's own pins; "internal" nets are created by part outputs. */
  kind: "in" | "out" | "internal";
  /** Position in the IN list or OUT list for pins, -1 for an internal net. */
  pinIndex: number;
  /** Position of bit 0 in the chip's flat array of net bits. */
  offset: number;
}

export interface ElabBinding {
  /** Position of the part's pin within its chip's input list (isInput) or output list. */
  pin: number;
  isInput: boolean;
  /** Lowest pin bit connected and the number of bits. */
  pinLo: number;
  width: number;
  /** Index into ElabChip.nets, or -1 for a constant. */
  net: number;
  /** Lowest net bit connected. */
  netLo: number;
  /** Value of a constant connection (net === -1). */
  value: 0 | 1;
  source: Binding;
}

export type PartKind = "nand" | "dff" | "builtin" | "chip";

export interface ElabPart {
  /** Position in the chip's PARTS list, from 0. */
  index: number;
  def: PartDef;
  kind: PartKind;
  /** Name of the part's chip. */
  chipName: string;
  builtin?: BuiltinChip;
  chip?: ElabChip;
  inputs: PinSpec[];
  outputs: PinSpec[];
  /** Every resolved connection in source order. */
  bindings: ElabBinding[];
  /** Connections grouped by pin: index = input ordinal, then inputs.length + output ordinal. */
  byPin: ElabBinding[][];
}

export interface ElabCounts {
  /** Nand gates after the whole hierarchy below this chip is expanded. */
  nand: number;
  dff: number;
  /** Built-in (non-primitive) parts. */
  builtin: number;
  /** Learner chip instances in the expanded hierarchy, this chip included. */
  instances: number;
  /** Net bits in the expanded hierarchy. */
  netBits: number;
}

export interface ElabChip {
  name: string;
  def: ChipDef;
  inputs: PinSpec[];
  outputs: PinSpec[];
  nets: ElabNet[];
  netByName: Map<string, number>;
  /** Total number of net bits (sum of the net widths). */
  netBits: number;
  parts: ElabPart[];
  /** Output pin -> input pins it reads without waiting for a clock edge, derived from the parts. */
  comb: Record<string, string[]>;
  /** True when the chip contains a DFF or a clocked built-in, however deep. */
  clocked: boolean;
  /** 1 for a chip made only of primitives and built-ins; the top counts its deepest learner chain. */
  depth: number;
  counts: ElabCounts;
}

export function isPrimitiveName(name: string): boolean {
  return name === "Nand" || name === "DFF";
}
