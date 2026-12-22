// Hierarchical traces, pin addressing by path, and the Recorder (docs/NAND_COURSE_ARCHITECTURE.md
// section 2: trace() "hierarchy with pin values after the last eval (for panels)" and
// record(pins) "sample pins each eval/tick/tock; to VCD / table").
//
// Paths. Parts are anonymous in the language, so a part is addressed by its position and chip:
//   "Top/2:Mux16/0:Not"  is part 0 (a Not) inside part 2 (a Mux16) of the top chip Top.
// The leading chip name is optional, and each segment may be written as
//   2:Mux16   2   Mux16   mux16   Mux16#2 (the second Mux16)   mux (a unique prefix, any case).
// A pin comes last: "Top/2:Mux16/sel", "sum[3]", "out[0..7]". On the top chip the pin can also be
// the name of one of its internal nets. Resolving a path never guesses between several matches.

import { closestName, maskTo, rangeText } from "./bits";
import type { ElabChip } from "./elabTypes";
import type { BuiltinInst, HNode, Netlist, PinWires } from "./netlist";
import { HdlError } from "./types";
import { gather } from "./wires";

// ---------------------------------------------------------------------------------------------
// Trace tree
// ---------------------------------------------------------------------------------------------

export interface TracePin {
  name: string;
  width: number;
  value: number;
}

export interface TraceNode {
  /** Hierarchical path, "Top", "Top/2:Mux16", "Top/2:Mux16/0:Not". */
  path: string;
  /** Chip name. */
  name: string;
  /** Position among the parent's parts; -1 for the top chip. */
  index: number;
  /** "chip": the learner's chip; "builtin": a reference chip; "primitive": Nand or DFF. */
  kind: "chip" | "builtin" | "primitive";
  clocked: boolean;
  inputs: TracePin[];
  outputs: TracePin[];
  /** Internal nets of a learner chip (not its own pins). */
  internal: TracePin[];
  children: TraceNode[];
  /** True when the parts below this chip were left out because of `maxDepth`. */
  collapsed?: boolean;
}

export interface TraceOptions {
  /** Levels of learner chips to expand below the top chip (default: all). */
  maxDepth?: number;
}

function pinValue(w: Uint8Array, name: string, width: number, wires: Int32Array): TracePin {
  return { name, width, value: gather(w, wires) };
}

function nodePins(node: HNode, w: Uint8Array): { inputs: TracePin[]; outputs: TracePin[]; internal: TracePin[] } {
  const inputs: TracePin[] = [];
  const outputs: TracePin[] = [];
  const internal: TracePin[] = [];
  for (const net of node.chip.nets) {
    const pin = pinValue(w, net.name, net.width, node.netWire.subarray(net.offset, net.offset + net.width));
    (net.kind === "in" ? inputs : net.kind === "out" ? outputs : internal).push(pin);
  }
  return { inputs, outputs, internal };
}

/** Wire ids of one pin of a Nand or DFF part, read from its parent's connections. */
function leafPinWires(parent: HNode, partIndex: number, input: boolean, pin: number): Int32Array {
  const part = parent.chip.parts[partIndex];
  if (!input) return Int32Array.of(parent.leafOut[partIndex]);
  const width = part.inputs[pin].width;
  const wires = new Int32Array(width);
  for (const binding of part.byPin[pin]) {
    for (let k = 0; k < binding.width; k++) {
      wires[binding.pinLo + k] = binding.net < 0 ? (binding.value ? 1 : 0) : parent.netWire[parent.chip.nets[binding.net].offset + binding.netLo + k];
    }
  }
  return wires;
}

function buildNode(node: HNode, w: Uint8Array, depth: number, maxDepth: number): TraceNode {
  const pins = nodePins(node, w);
  const result: TraceNode = {
    path: node.path, name: node.chip.name, index: node.index, kind: "chip", clocked: node.chip.clocked,
    inputs: pins.inputs, outputs: pins.outputs, internal: pins.internal, children: [],
  };
  if (depth >= maxDepth) {
    if (node.chip.parts.length > 0) result.collapsed = true;
    return result;
  }
  node.chip.parts.forEach((part, index) => {
    const child = node.children[index];
    if (child && "netWire" in child) {
      result.children.push(buildNode(child, w, depth + 1, maxDepth));
    } else if (child) {
      const inst = child as BuiltinInst;
      result.children.push({
        path: inst.path, name: inst.chip.name, index, kind: "builtin", clocked: inst.chip.clocked,
        inputs: inst.inputs.map(p => pinValue(w, p.name, p.width, p.wires)),
        outputs: inst.outputs.map(p => pinValue(w, p.name, p.width, p.wires)),
        internal: [], children: [],
      });
    } else {
      result.children.push({
        path: `${node.path}/${index}:${part.chipName}`, name: part.chipName, index, kind: "primitive", clocked: part.kind === "dff",
        inputs: part.inputs.map((p, i) => pinValue(w, p.name, p.width, leafPinWires(node, index, true, i))),
        outputs: part.outputs.map(p => pinValue(w, p.name, p.width, leafPinWires(node, index, false, 0))),
        internal: [], children: [],
      });
    }
  });
  return result;
}

export function buildTrace(netlist: Netlist, w: Uint8Array, options: TraceOptions = {}): TraceNode {
  const maxDepth = options.maxDepth === undefined ? Number.POSITIVE_INFINITY : Math.max(0, options.maxDepth);
  return buildNode(netlist.root, w, 0, maxDepth);
}

/** Find a node of a trace tree by its path (exact match). */
export function findTraceNode(root: TraceNode, path: string): TraceNode | undefined {
  if (root.path === path) return root;
  for (const child of root.children) {
    if (path === child.path || path.startsWith(`${child.path}/`)) {
      const found = findTraceNode(child, path);
      if (found) return found;
    }
  }
  return undefined;
}

/** A readable indented listing of a trace tree, for logs, tests and text panels. */
export function formatTrace(node: TraceNode, indent = ""): string {
  const show = (pins: TracePin[]): string => pins.map(p => `${p.name}=${p.width > 1 ? `${p.value} (${maskTo(p.value, p.width).toString(2).padStart(p.width, "0")})` : p.value}`).join(" ");
  const lines = [`${indent}${node.path}  ${node.kind === "chip" ? "" : `[${node.kind}] `}in: ${show(node.inputs)}  out: ${show(node.outputs)}${node.internal.length ? `  nets: ${show(node.internal)}` : ""}`];
  for (const child of node.children) lines.push(formatTrace(child, `${indent}  `));
  return lines.join("\n");
}

// ---------------------------------------------------------------------------------------------
// Pin and part addressing
// ---------------------------------------------------------------------------------------------

export interface ResolvedPin {
  /** What the caller wrote. */
  spec: string;
  /** Canonical scope segments from the top chip down ("Top", "2:Mux16", ...). */
  scope: string[];
  /** Pin or net name, with the slice if any ("sum", "out[3]", "out[0..7]"). */
  name: string;
  kind: "input" | "output" | "internal";
  width: number;
  wires: Int32Array;
}

const PIN_REF = /^([A-Za-z_][A-Za-z0-9_]*)(?:\[\s*(\d+)\s*(?:\.\.\s*(\d+)\s*)?\])?$/;

function partList(chip: ElabChip): string {
  return chip.parts.length === 0 ? "none" : chip.parts.map(p => `${p.index}:${p.chipName}`).join(", ");
}

/** The index of the part of `chip` that a path segment names. */
export function matchPart(chip: ElabChip, segment: string): number {
  const parts = chip.parts;
  let m = /^(\d+)$/.exec(segment);
  if (m) {
    const index = Number(m[1]);
    if (index < parts.length) return index;
    throw new HdlError(`Chip ${chip.name} has no part number ${index}.`, `Its parts are: ${partList(chip)}.`);
  }
  m = /^(\d+):(.+)$/.exec(segment);
  if (m) {
    const index = Number(m[1]);
    if (index >= parts.length) throw new HdlError(`Chip ${chip.name} has no part number ${index}.`, `Its parts are: ${partList(chip)}.`);
    if (parts[index].chipName.toLowerCase() === m[2].toLowerCase()) return index;
    throw new HdlError(`Part ${index} of ${chip.name} is a ${parts[index].chipName}, not a ${m[2]}.`, `Its parts are: ${partList(chip)}.`);
  }
  m = /^(.+)#(\d+)$/.exec(segment);
  if (m) {
    const same = parts.filter(p => p.chipName.toLowerCase() === m![1].toLowerCase());
    const nth = Number(m[2]);
    if (nth >= 1 && nth <= same.length) return same[nth - 1].index;
    throw new HdlError(`Chip ${chip.name} has ${same.length} ${m[1]} part(s), so ${segment} does not exist.`, `Its parts are: ${partList(chip)}.`);
  }
  const wanted = segment.toLowerCase();
  const exact = parts.filter(p => p.chipName === segment);
  const folded = parts.filter(p => p.chipName.toLowerCase() === wanted);
  const prefix = parts.filter(p => p.chipName.toLowerCase().startsWith(wanted));
  const pick = exact.length > 0 ? exact : folded.length > 0 ? folded : prefix;
  if (pick.length === 1) return pick[0].index;
  if (pick.length > 1) {
    throw new HdlError(`More than one part of ${chip.name} matches "${segment}": ${pick.map(p => `${p.index}:${p.chipName}`).join(", ")}.`, `Write the part number, for example ${pick[0].index}:${pick[0].chipName}, or ${pick[0].chipName}#1.`);
  }
  const guess = closestName(segment, parts.map(p => p.chipName));
  throw new HdlError(`Chip ${chip.name} has no part called "${segment}".`, `${guess ? `Did you mean "${guess}"? ` : ""}Its parts are: ${partList(chip)}.`);
}

type Target =
  | { kind: "chip"; node: HNode; scope: string[] }
  | { kind: "builtin"; inst: BuiltinInst; scope: string[] }
  | { kind: "leaf"; parent: HNode; index: number; scope: string[] };

function walk(netlist: Netlist, segments: string[], spec: string): Target {
  let node = netlist.root;
  const scope = [node.chip.name];
  let rest = segments;
  if (rest.length > 0 && rest[0].toLowerCase() === node.chip.name.toLowerCase()) rest = rest.slice(1);
  let target: Target = { kind: "chip", node, scope: [...scope] };
  for (let i = 0; i < rest.length; i++) {
    const index = matchPart(node.chip, rest[i]);
    const part = node.chip.parts[index];
    const child = node.children[index];
    scope.push(`${index}:${part.chipName}`);
    if (child && "netWire" in child) {
      node = child;
      target = { kind: "chip", node, scope: [...scope] };
    } else if (child) {
      if (i < rest.length - 1) throw new HdlError(`"${spec}": ${part.chipName} is a built-in chip, so it has no parts to look into.`);
      target = { kind: "builtin", inst: child as BuiltinInst, scope: [...scope] };
    } else {
      if (i < rest.length - 1) throw new HdlError(`"${spec}": ${part.chipName} is a primitive, so it has no parts to look into.`);
      target = { kind: "leaf", parent: node, index, scope: [...scope] };
    }
  }
  return target;
}

function slicePin(wires: Int32Array, width: number, name: string, lo: number | undefined, hi: number | undefined, spec: string): { wires: Int32Array; width: number; name: string } {
  if (lo === undefined) return { wires, width, name };
  const high = hi ?? lo;
  if (high >= width || high < lo) {
    throw new HdlError(`"${spec}": ${name} is ${width} bit${width === 1 ? "" : "s"} wide, so [${rangeText(lo, high)}] does not exist.`, `Its bits are numbered 0 to ${width - 1}.`);
  }
  return { wires: wires.slice(lo, high + 1), width: high - lo + 1, name: `${name}[${rangeText(lo, high)}]` };
}

/** Resolve "pin", "pin[3]", "Top/2:Mux16/sel" and so on to the wires that carry it. */
export function resolvePin(netlist: Netlist, spec: string): ResolvedPin {
  if (typeof spec !== "string" || spec.trim() === "") throw new HdlError("A pin name is needed.");
  const segments = spec.split("/").map(s => s.trim());
  if (segments.some(s => s === "")) throw new HdlError(`"${spec}" is not a valid pin path.`, "Write parts and the pin separated by single slashes, as in Top/2:Mux16/sel.");
  const pinText = segments.pop() as string;
  const m = PIN_REF.exec(pinText);
  if (!m) throw new HdlError(`"${pinText}" is not a valid pin name.`, "Write the pin name, optionally with a bit or bit range: sum, out[3], out[0..7].");
  const [, pinName, loText, hiText] = m;
  const lo = loText === undefined ? undefined : Number(loText);
  const hi = hiText === undefined ? undefined : Number(hiText);
  const target = walk(netlist, segments, spec);

  const unknown = (known: string[]): HdlError => {
    const guess = closestName(pinName, known);
    return new HdlError(`There is no pin called "${pinName}" at "${target.scope.join("/")}".`, `${guess ? `Did you mean "${guess}"? ` : ""}Pins here: ${known.join(", ") || "none"}.`);
  };

  if (target.kind === "chip") {
    const chip = target.node.chip;
    const index = chip.netByName.get(pinName);
    if (index === undefined) throw unknown(chip.nets.map(n => n.name));
    const net = chip.nets[index];
    const wires = target.node.netWire.slice(net.offset, net.offset + net.width);
    const s = slicePin(wires, net.width, net.name, lo, hi, spec);
    return { spec, scope: target.scope, name: s.name, kind: net.kind === "in" ? "input" : net.kind === "out" ? "output" : "internal", width: s.width, wires: s.wires };
  }
  if (target.kind === "builtin") {
    const inst = target.inst;
    const all: { pin: PinWires; kind: "input" | "output" }[] = [
      ...inst.inputs.map(pin => ({ pin, kind: "input" as const })),
      ...inst.outputs.map(pin => ({ pin, kind: "output" as const })),
    ];
    const found = all.find(e => e.pin.name === pinName);
    if (!found) throw unknown(all.map(e => e.pin.name));
    const s = slicePin(found.pin.wires.slice(), found.pin.width, found.pin.name, lo, hi, spec);
    return { spec, scope: target.scope, name: s.name, kind: found.kind, width: s.width, wires: s.wires };
  }
  const part = target.parent.chip.parts[target.index];
  const inIndex = part.inputs.findIndex(p => p.name === pinName);
  const outIndex = part.outputs.findIndex(p => p.name === pinName);
  if (inIndex < 0 && outIndex < 0) throw unknown([...part.inputs, ...part.outputs].map(p => p.name));
  const spec1 = inIndex >= 0 ? part.inputs[inIndex] : part.outputs[outIndex];
  const wires = leafPinWires(target.parent, target.index, inIndex >= 0, Math.max(inIndex, 0));
  const s = slicePin(wires, spec1.width, spec1.name, lo, hi, spec);
  return { spec, scope: target.scope, name: s.name, kind: inIndex >= 0 ? "input" : "output", width: s.width, wires: s.wires };
}

/** The built-in instance a path names, or undefined when it names something else or is ambiguous. */
export function findBuiltin(netlist: Netlist, path: string): BuiltinInst | undefined {
  if (typeof path !== "string" || path.trim() === "") return undefined;
  const segments = path.split("/").map(s => s.trim()).filter(s => s !== "");
  try {
    const target = walk(netlist, segments, path);
    if (target.kind === "builtin") return target.inst;
    if (target.kind === "chip" || target.kind === "leaf") return undefined;
  } catch {
    // fall through to the name search below
  }
  // A single bare chip name finds the one built-in of that name anywhere in the design.
  if (segments.length === 1) {
    const wanted = segments[0].toLowerCase();
    const named = netlist.insts.filter(inst => inst.chip.name.toLowerCase() === wanted);
    if (named.length === 1) return named[0];
    const prefixed = netlist.insts.filter(inst => inst.chip.name.toLowerCase().startsWith(wanted));
    if (named.length === 0 && prefixed.length === 1) return prefixed[0];
  }
  return undefined;
}

/** Every built-in instance with its path, for a UI that lets the learner pick one. */
export function listBuiltins(netlist: Netlist): { path: string; chip: string; instance: BuiltinInst["instance"] }[] {
  return netlist.insts.map(inst => ({ path: inst.path, chip: inst.chip.name, instance: inst.instance }));
}

// ---------------------------------------------------------------------------------------------
// Recorder
// ---------------------------------------------------------------------------------------------

export type SamplePhase = "eval" | "tick" | "tock" | "reset";

export interface RecordedPin {
  spec: string;
  scope: string[];
  name: string;
  width: number;
  wires: Int32Array;
}

export interface Sample {
  /** Sample number from 0; one time unit per sample in the VCD. */
  time: number;
  phase: SamplePhase;
  /** Completed tock count when the sample was taken. */
  cycle: number;
  /** Clock level: 1 between a tick and the next tock, 0 otherwise. */
  clk: 0 | 1;
  values: number[];
}

/**
 * Samples selected pins every time the machine settles (eval), takes a rising edge (tick), takes a
 * falling edge (tock) or resets. The first sample is taken when the recorder is created.
 */
export class Recorder {
  readonly samples: Sample[] = [];
  /** True when sampling stopped because `maxSamples` was reached. */
  truncated = false;

  constructor(readonly pins: RecordedPin[], readonly maxSamples = 100_000) {}

  capture(w: Uint8Array, phase: SamplePhase, cycle: number, clk: 0 | 1): void {
    if (this.samples.length >= this.maxSamples) { this.truncated = true; return; }
    this.samples.push({ time: this.samples.length, phase, cycle, clk, values: this.pins.map(pin => gather(w, pin.wires)) });
  }

  clear(): void {
    this.samples.length = 0;
    this.truncated = false;
  }

  /** Value of a pin at a sample. */
  value(sample: number, pin: number): number {
    return this.samples[sample].values[pin];
  }

  /** A plain-text table, one row per sample: time, phase, cycle, clock and the pin values. */
  toTable(radix: "bin" | "dec" | "hex" = "dec"): string {
    const fmt = (value: number, width: number): string =>
      radix === "bin" ? maskTo(value, width).toString(2).padStart(width, "0")
        : radix === "hex" ? maskTo(value, width).toString(16).toUpperCase().padStart(Math.ceil(width / 4), "0")
          : String(value);
    const header = ["t", "phase", "cycle", "clk", ...this.pins.map(p => p.spec)];
    const rows = this.samples.map(s => [String(s.time), s.phase, String(s.cycle), String(s.clk), ...s.values.map((v, i) => fmt(v, this.pins[i].width))]);
    const widths = header.map((h, i) => Math.max(h.length, ...rows.map(r => r[i].length)));
    const line = (cells: string[]): string => cells.map((c, i) => c.padEnd(widths[i])).join("  ").trimEnd();
    return [line(header), ...rows.map(line)].join("\n");
  }
}
