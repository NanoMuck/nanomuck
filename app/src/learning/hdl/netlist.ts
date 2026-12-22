// Flattening: expand the elaborated hierarchy into one levelised netlist held in typed arrays
// (docs/NAND_COURSE_ARCHITECTURE.md section 8: "flattens the learner's chips to a levelised NAND/DFF
// netlist in typed arrays").
//
//   * every net BIT of every chip instance is a wire (a 0/1 byte); buses only exist at the edges
//     (pins of the machine, pins of built-in parts), where bits are packed into numbers up to 32 bits;
//   * Nand and DFF are the only leaf gates; each built-in part is an instance whose outputs are
//     computed in "groups" (outputs with the same combinational inputs), so a RAM or a CPU whose
//     outputs depend on different inputs can sit inside a feedback loop without a false cycle;
//   * the wires of a connection are shared, not copied: a child's pin is the same wire as the parent's
//     net bit (union-find), so flattening adds no gates and no work at run time for hierarchy;
//   * nodes are sorted by level (longest path from a source), so one pass over the schedule settles
//     all combinational logic.
//
// A hierarchy map (HNode / BuiltinInst) is kept so trace(), record() and get() can still address
// parts and pins by path.

import type { ElabBinding, ElabChip, ElabPart } from "./elabTypes";
import { dependsOnInputs } from "./loops";
import { HdlError, type BuiltinChip, type BuiltinInstance, type Limits } from "./types";

export interface PinWires {
  name: string;
  width: number;
  /** Wire id of each bit, bit 0 first. */
  wires: Int32Array;
}

export interface EvalGroup {
  inst: BuiltinInst;
  /** Output pins computed by this group. */
  outputs: PinWires[];
}

/** One built-in part of the flattened design. */
export interface BuiltinInst {
  chip: BuiltinChip;
  /** The elaborated part this instance was created from. */
  part: ElabPart;
  instance: BuiltinInstance;
  /** Hierarchical path, such as "Top/3:RAM8". */
  path: string;
  /** Part index in the parent chip. */
  index: number;
  inputs: PinWires[];
  outputs: PinWires[];
  groups: EvalGroup[];
}

/** One learner-chip instance of the hierarchy. */
export interface HNode {
  chip: ElabChip;
  path: string;
  index: number;
  /** Wire id of every net bit of this instance (the chip's own pins and its internal nets). */
  netWire: Int32Array;
  /** Per part: the child instance, the built-in instance, or undefined for a Nand or DFF. */
  children: (HNode | BuiltinInst | undefined)[];
  /** Per part: wire id of the output of a Nand or DFF part, -1 for other parts. */
  leafOut: Int32Array;
}

export interface Netlist {
  wireCount: number;
  nandCount: number;
  nandA: Int32Array;
  nandB: Int32Array;
  /** The output wire of sorted gate i is nandBase + i. */
  nandBase: number;
  dffCount: number;
  dffIn: Int32Array;
  dffOut: Int32Array;
  insts: BuiltinInst[];
  /** Built-in instances that keep state (tick/tock are called on these). */
  clockedInsts: BuiltinInst[];
  groups: EvalGroup[];
  /** Schedule: op k is a run of gates [opFrom, opTo) when opKind is 0, or group number opFrom when 1. */
  opKind: Uint8Array;
  opFrom: Int32Array;
  opTo: Int32Array;
  levels: number;
  root: HNode;
  inputs: PinWires[];
  outputs: PinWires[];
}

const WIRE0 = 0;
const WIRE1 = 1;

class Flattener {
  private rep: number[] = [0, 1];
  private readonly nandA: number[] = [];
  private readonly nandB: number[] = [];
  private readonly nandO: number[] = [];
  private readonly dffI: number[] = [];
  private readonly dffO: number[] = [];
  private readonly insts: BuiltinInst[] = [];
  private readonly nodes: HNode[] = [];

  constructor(private readonly limits: Limits) {}

  private newWire(): number {
    this.rep.push(this.rep.length);
    return this.rep.length - 1;
  }
  private find(x: number): number {
    const rep = this.rep;
    let root = x;
    while (rep[root] !== root) root = rep[root];
    while (rep[x] !== root) { const next = rep[x]; rep[x] = root; x = next; }
    return root;
  }
  private union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return;
    // Keep the constants' classes anchored on wires 0 and 1.
    if (rb === WIRE0 || rb === WIRE1) this.rep[ra] = rb; else this.rep[rb] = ra;
  }

  private bitWire(chip: ElabChip, netWire: Int32Array, binding: ElabBinding, k: number): number {
    if (binding.net < 0) return binding.value ? WIRE1 : WIRE0;
    return netWire[chip.nets[binding.net].offset + binding.netLo + k];
  }

  private inputWires(chip: ElabChip, netWire: Int32Array, part: ElabPart, pin: number): number[] {
    const wires = new Array<number>(part.inputs[pin].width);
    for (const binding of part.byPin[pin]) {
      for (let k = 0; k < binding.width; k++) wires[binding.pinLo + k] = this.bitWire(chip, netWire, binding, k);
    }
    return wires;
  }

  /** Wires of an output pin: the first bound net bit, aliases unified, a fresh wire when unbound. */
  private outputWires(chip: ElabChip, netWire: Int32Array, part: ElabPart, out: number): number[] {
    const width = part.outputs[out].width;
    const wires = new Array<number>(width).fill(-1);
    for (const binding of part.byPin[part.inputs.length + out]) {
      for (let k = 0; k < binding.width; k++) {
        const w = this.bitWire(chip, netWire, binding, k);
        const bit = binding.pinLo + k;
        if (wires[bit] < 0) wires[bit] = w; else this.union(wires[bit], w);
      }
    }
    for (let bit = 0; bit < width; bit++) if (wires[bit] < 0) wires[bit] = this.newWire();
    return wires;
  }

  private instantiate(chip: ElabChip, inWires: number[][], path: string, index: number): HNode {
    const netWire = new Int32Array(chip.netBits);
    for (let i = 0; i < chip.inputs.length; i++) {
      const net = chip.nets[i];
      for (let k = 0; k < net.width; k++) netWire[net.offset + k] = inWires[i][k];
    }
    for (let n = chip.inputs.length; n < chip.nets.length; n++) {
      const net = chip.nets[n];
      for (let k = 0; k < net.width; k++) netWire[net.offset + k] = this.newWire();
    }
    const node: HNode = { chip, path, index, netWire, children: new Array(chip.parts.length), leafOut: new Int32Array(chip.parts.length).fill(-1) };
    this.nodes.push(node);
    if (this.nandA.length + this.dffI.length + this.insts.length > this.limits.maxGates) {
      throw new HdlError(`The design expands to more than ${this.limits.maxGates.toLocaleString("en-US")} gates.`, "Look for a chip that uses the next level down many more times than you intend.");
    }

    for (const part of chip.parts) {
      if (part.kind === "nand") {
        const a = this.bitWire(chip, netWire, part.byPin[0][0], 0);
        const b = this.bitWire(chip, netWire, part.byPin[1][0], 0);
        const o = this.outputWires(chip, netWire, part, 0)[0];
        this.nandA.push(a); this.nandB.push(b); this.nandO.push(o);
        node.leafOut[part.index] = o;
        continue;
      }
      if (part.kind === "dff") {
        const d = this.bitWire(chip, netWire, part.byPin[0][0], 0);
        const o = this.outputWires(chip, netWire, part, 0)[0];
        this.dffI.push(d); this.dffO.push(o);
        node.leafOut[part.index] = o;
        continue;
      }
      const inW = part.inputs.map((_, i) => this.inputWires(chip, netWire, part, i));
      const outW = part.outputs.map((_, o) => this.outputWires(chip, netWire, part, o));
      const childPath = `${path}/${part.index}:${part.chipName}`;
      if (part.kind === "chip") {
        const child = part.chip!;
        const childNode = this.instantiate(child, inW, childPath, part.index);
        node.children[part.index] = childNode;
        for (let o = 0; o < part.outputs.length; o++) {
          const net = child.nets[child.inputs.length + o];
          for (let k = 0; k < net.width; k++) this.union(outW[o][k], childNode.netWire[net.offset + k]);
        }
        continue;
      }
      const chipDef = part.builtin!;
      const instance = chipDef.create();
      const inst: BuiltinInst = {
        chip: chipDef, part, instance, path: childPath, index: part.index,
        inputs: part.inputs.map((p, i) => ({ name: p.name, width: p.width, wires: Int32Array.from(inW[i]) })),
        outputs: part.outputs.map((p, o) => ({ name: p.name, width: p.width, wires: Int32Array.from(outW[o]) })),
        groups: [],
      };
      this.insts.push(inst);
      node.children[part.index] = inst;
    }
    return node;
  }

  run(top: ElabChip): Netlist {
    const topIn = top.inputs.map(pin => Array.from({ length: pin.width }, () => this.newWire()));
    const root = this.instantiate(top, topIn, top.name, -1);
    return this.finalize(top, root, topIn);
  }

  private finalize(top: ElabChip, root: HNode, topIn: number[][]): Netlist {
    const total = this.rep.length;
    const rootOf = new Int32Array(total);
    for (let i = 0; i < total; i++) rootOf[i] = this.find(i);
    if (rootOf[WIRE0] === rootOf[WIRE1]) throw new HdlError("Internal error: the constants 0 and 1 were joined.");
    const nNand = this.nandA.length;
    const nDff = this.dffI.length;

    // ---- who drives each wire class ------------------------------------------------------
    const driver = new Int32Array(total).fill(-1); // node id (gate index, or nNand + group index)
    const sourced = new Uint8Array(total);
    const claim = (cls: number): void => {
      if (sourced[cls] || driver[cls] >= 0) throw new HdlError("Internal error: a wire has two drivers.", "This is a bug in the simulator, not in your chip.");
      sourced[cls] = 1;
    };
    sourced[rootOf[WIRE0]] = 1;
    sourced[rootOf[WIRE1]] = 1;
    for (const pin of topIn) for (const w of pin) claim(rootOf[w]);
    for (let j = 0; j < nDff; j++) claim(rootOf[this.dffO[j]]);
    for (let i = 0; i < nNand; i++) {
      const cls = rootOf[this.nandO[i]];
      if (sourced[cls] || driver[cls] >= 0) throw new HdlError("Internal error: a wire has two drivers.", "This is a bug in the simulator, not in your chip.");
      driver[cls] = i;
    }

    // Groups: outputs of one built-in instance that share the same combinational inputs.
    const groups: EvalGroup[] = [];
    const groupDeps: number[][] = [];
    for (const inst of this.insts) {
      const part = inst.part;
      const byKey = new Map<string, { outputs: number[]; deps: number[] }>();
      part.outputs.forEach((_, o) => {
        const deps = dependsOnInputs(part, o);
        const key = deps.join(",");
        let entry = byKey.get(key);
        if (!entry) { entry = { outputs: [], deps }; byKey.set(key, entry); }
        entry.outputs.push(o);
      });
      for (const entry of byKey.values()) {
        const group: EvalGroup = { inst, outputs: entry.outputs.map(o => inst.outputs[o]) };
        const nodeId = nNand + groups.length;
        groups.push(group);
        inst.groups.push(group);
        const deps: number[] = [];
        for (const i of entry.deps) for (const w of inst.inputs[i].wires) deps.push(w);
        groupDeps.push(deps);
        for (const pin of group.outputs) {
          for (const w of pin.wires) {
            const cls = rootOf[w];
            if (sourced[cls] || driver[cls] >= 0) throw new HdlError("Internal error: a wire has two drivers.", "This is a bug in the simulator, not in your chip.");
            driver[cls] = nodeId;
          }
        }
      }
    }
    const nodeCount = nNand + groups.length;

    // ---- levels: Kahn's algorithm over the nodes ----------------------------------------
    const edgeCount = new Int32Array(nodeCount + 1);
    const inputsOf = (n: number, visit: (cls: number) => void): void => {
      if (n < nNand) { visit(rootOf[this.nandA[n]]); visit(rootOf[this.nandB[n]]); }
      else for (const w of groupDeps[n - nNand]) visit(rootOf[w]);
    };
    const indegree = new Int32Array(nodeCount);
    for (let n = 0; n < nodeCount; n++) {
      inputsOf(n, cls => { const d = driver[cls]; if (d >= 0) { edgeCount[d + 1]++; indegree[n]++; } });
    }
    for (let n = 0; n < nodeCount; n++) edgeCount[n + 1] += edgeCount[n];
    const consumers = new Int32Array(edgeCount[nodeCount]);
    const cursor = edgeCount.slice(0, nodeCount);
    for (let n = 0; n < nodeCount; n++) {
      inputsOf(n, cls => { const d = driver[cls]; if (d >= 0) consumers[cursor[d]++] = n; });
    }
    const level = new Int32Array(nodeCount);
    const queue = new Int32Array(nodeCount);
    let head = 0;
    let tail = 0;
    for (let n = 0; n < nodeCount; n++) if (indegree[n] === 0) queue[tail++] = n;
    let maxLevel = 0;
    while (head < tail) {
      const n = queue[head++];
      if (level[n] > maxLevel) maxLevel = level[n];
      for (let e = edgeCount[n]; e < edgeCount[n + 1]; e++) {
        const c = consumers[e];
        if (level[c] < level[n] + 1) level[c] = level[n] + 1;
        if (--indegree[c] === 0) queue[tail++] = c;
      }
    }
    if (tail < nodeCount) {
      throw new HdlError("Internal error: the flattened design still contains a combinational loop.", "This is a bug in the simulator, not in your chip.");
    }
    const levels = nodeCount === 0 ? 0 : maxLevel + 1;

    // ---- order: gates by level, groups by level ----------------------------------------------
    const gateCountByLevel = new Int32Array(levels + 1);
    for (let i = 0; i < nNand; i++) gateCountByLevel[level[i] + 1]++;
    for (let l = 0; l < levels; l++) gateCountByLevel[l + 1] += gateCountByLevel[l];
    const gateOrder = new Int32Array(nNand);
    const gateFill = gateCountByLevel.slice(0, levels);
    for (let i = 0; i < nNand; i++) gateOrder[gateFill[level[i]]++] = i;
    const groupsAtLevel: number[][] = Array.from({ length: levels }, () => []);
    for (let g = 0; g < groups.length; g++) groupsAtLevel[level[nNand + g]].push(g);

    // ---- final wire numbers: constants, inputs, flip-flops, built-in outputs, gates in order ---
    const newId = new Int32Array(total).fill(-1);
    let next = 0;
    const assign = (cls: number): void => { if (newId[cls] < 0) newId[cls] = next++; };
    assign(rootOf[WIRE0]);
    assign(rootOf[WIRE1]);
    for (const pin of topIn) for (const w of pin) assign(rootOf[w]);
    for (let j = 0; j < nDff; j++) assign(rootOf[this.dffO[j]]);
    for (const inst of this.insts) for (const pin of inst.outputs) for (const w of pin.wires) assign(rootOf[w]);
    const nandBase = next;
    for (let pos = 0; pos < nNand; pos++) assign(rootOf[this.nandO[gateOrder[pos]]]);
    for (let w = 0; w < total; w++) assign(rootOf[w]); // anything left (never read or driven)
    const wireCount = next;
    const map = (w: number): number => newId[rootOf[w]];

    const nandA = new Int32Array(nNand);
    const nandB = new Int32Array(nNand);
    for (let pos = 0; pos < nNand; pos++) {
      const i = gateOrder[pos];
      nandA[pos] = map(this.nandA[i]);
      nandB[pos] = map(this.nandB[i]);
    }
    const dffIn = new Int32Array(nDff);
    const dffOut = new Int32Array(nDff);
    for (let j = 0; j < nDff; j++) { dffIn[j] = map(this.dffI[j]); dffOut[j] = map(this.dffO[j]); }
    for (const node of this.nodes) {
      for (let k = 0; k < node.netWire.length; k++) node.netWire[k] = map(node.netWire[k]);
      for (let k = 0; k < node.leafOut.length; k++) if (node.leafOut[k] >= 0) node.leafOut[k] = map(node.leafOut[k]);
    }
    for (const inst of this.insts) {
      for (const pin of inst.inputs) for (let k = 0; k < pin.wires.length; k++) pin.wires[k] = map(pin.wires[k]);
      for (const pin of inst.outputs) for (let k = 0; k < pin.wires.length; k++) pin.wires[k] = map(pin.wires[k]);
    }

    // ---- schedule ------------------------------------------------------------------------
    const kinds: number[] = [];
    const froms: number[] = [];
    const tos: number[] = [];
    let run = 0; // next gate position not yet scheduled
    for (let l = 0; l < levels; l++) {
      const end = gateCountByLevel[l + 1];
      if (end > run) {
        const last = kinds.length - 1;
        if (last >= 0 && kinds[last] === 0 && tos[last] === run) tos[last] = end;
        else { kinds.push(0); froms.push(run); tos.push(end); }
        run = end;
      }
      for (const g of groupsAtLevel[l]) { kinds.push(1); froms.push(g); tos.push(g + 1); }
    }

    const pinWires = (wires: number[][], pins: ElabChip["inputs"]): PinWires[] =>
      pins.map((pin, i) => ({ name: pin.name, width: pin.width, wires: Int32Array.from(wires[i], map) }));
    const outWires = top.outputs.map((pin, i) => {
      const net = top.nets[top.inputs.length + i];
      return Array.from({ length: pin.width }, (_, k) => root.netWire[net.offset + k]);
    });
    return {
      wireCount, nandCount: nNand, nandA, nandB, nandBase, dffCount: nDff, dffIn, dffOut,
      insts: this.insts, clockedInsts: this.insts.filter(inst => inst.chip.clocked), groups,
      opKind: Uint8Array.from(kinds), opFrom: Int32Array.from(froms), opTo: Int32Array.from(tos),
      levels, root,
      inputs: pinWires(topIn, top.inputs),
      // Output wires are already final ids (read from the mapped root.netWire).
      outputs: top.outputs.map((pin, i) => ({ name: pin.name, width: pin.width, wires: Int32Array.from(outWires[i]) })),
    };
  }
}

export function buildNetlist(top: ElabChip, limits: Limits): Netlist {
  const flattener = new Flattener(limits);
  return flattener.run(top);
}
