// Combinational-loop detection and derivation of a chip's own dependency map
// (docs/NAND_COURSE_ARCHITECTURE.md section 2, "Combinational loops").
//
// Detection is per pin pair, not per chip. Inside one chip the graph has a node for every net BIT
// (so an adder that wires carry[0] into the next stage is not a loop) and, for every connected
// output pin of every part, a "hub" node: each net bit read by an input pin that the output depends
// on points to the hub, and the hub points to the net bits that output pin drives. A part's
// dependency map comes from `comb` (built-ins and learner chips alike); when it is absent every
// output depends on every input. A DFF output, a Bit/Register/PC output and a RAM's data input
// therefore add no edge, and a loop is only reported when a path of combinational edges closes.

import type { ElabChip, ElabPart } from "./elabTypes";

export interface CombCycle {
  /** Net bits (offsets into the chip's net-bit array) in signal-flow order; the last feeds the first. */
  bits: number[];
  /** parts[i] is the index of the part through which bits[i] feeds bits[i+1]. */
  parts: number[];
}

export interface CombAnalysis {
  cycles: CombCycle[];
  /** Output pin -> input pins it reads combinationally. Only meaningful when there are no cycles. */
  comb: Record<string, string[]>;
}

type Shape = Pick<ElabChip, "nets" | "netBits" | "inputs" | "outputs"> & { parts: readonly ElabPart[] };

/** The dependency map of a part's chip, or undefined when every output depends on every input. */
export function partCombMap(part: ElabPart): Record<string, string[]> | undefined {
  return part.kind === "chip" ? part.chip?.comb : part.builtin?.comb;
}

/** Input pin ordinals (within the part's chip) that the given output pin reads combinationally. */
export function dependsOnInputs(part: ElabPart, outputIndex: number): number[] {
  const map = partCombMap(part);
  const name = part.outputs[outputIndex].name;
  const listed = map ? map[name] : undefined;
  const result: number[] = [];
  for (let i = 0; i < part.inputs.length; i++) {
    if (!listed || listed.includes(part.inputs[i].name)) result.push(i);
  }
  return result;
}

export function analyseCombinational(chip: Shape, maxCycles = 3): CombAnalysis {
  const B = chip.netBits;
  const hubPart: number[] = [];
  const from: number[] = [];
  const to: number[] = [];

  for (const part of chip.parts) {
    const inCount = part.inputs.length;
    for (let o = 0; o < part.outputs.length; o++) {
      const outBindings = part.byPin[inCount + o];
      if (!outBindings || outBindings.length === 0) continue;
      const hub = B + hubPart.length;
      hubPart.push(part.index);
      for (const i of dependsOnInputs(part, o)) {
        for (const binding of part.byPin[i]) {
          if (binding.net < 0) continue;
          const base = chip.nets[binding.net].offset + binding.netLo;
          for (let k = 0; k < binding.width; k++) { from.push(base + k); to.push(hub); }
        }
      }
      for (const binding of outBindings) {
        const base = chip.nets[binding.net].offset + binding.netLo;
        for (let k = 0; k < binding.width; k++) { from.push(hub); to.push(base + k); }
      }
    }
  }

  const N = B + hubPart.length;
  const E = from.length;
  const start = new Int32Array(N + 1);
  for (let e = 0; e < E; e++) start[from[e] + 1]++;
  for (let n = 0; n < N; n++) start[n + 1] += start[n];
  const adj = new Int32Array(E);
  const fill = start.slice(0, N);
  for (let e = 0; e < E; e++) adj[fill[from[e]]++] = to[e];

  // ---- cycle search: iterative depth-first search with an explicit path ----------------------
  const color = new Uint8Array(N);
  const position = new Int32Array(N).fill(-1);
  const cursor = new Int32Array(N);
  const path: number[] = [];
  const cycles: CombCycle[] = [];
  const seen = new Set<string>();
  search: for (let s = 0; s < N; s++) {
    if (color[s] !== 0) continue;
    color[s] = 1; position[s] = 0; cursor[s] = start[s]; path.push(s);
    while (path.length > 0) {
      const u = path[path.length - 1];
      if (cursor[u] < start[u + 1]) {
        const v = adj[cursor[u]++];
        if (color[v] === 0) {
          color[v] = 1; position[v] = path.length; cursor[v] = start[v]; path.push(v);
        } else if (color[v] === 1) {
          const cycle = toCycle(path.slice(position[v]), B, hubPart);
          // Loops through the same set of parts are one mistake, however many bits they pass.
          const key = [...new Set(cycle.parts)].sort((a, b) => a - b).join(",");
          if (!seen.has(key)) {
            seen.add(key);
            cycles.push(cycle);
            if (cycles.length >= maxCycles) break search;
          }
        }
      } else {
        color[u] = 2; position[u] = -1; path.pop();
      }
    }
  }
  if (cycles.length > 0) return { cycles, comb: {} };

  // ---- derived map: which input pins can reach each output pin ------------------------------
  const rstart = new Int32Array(N + 1);
  for (let e = 0; e < E; e++) rstart[to[e] + 1]++;
  for (let n = 0; n < N; n++) rstart[n + 1] += rstart[n];
  const radj = new Int32Array(E);
  const rfill = rstart.slice(0, N);
  for (let e = 0; e < E; e++) radj[rfill[to[e]]++] = from[e];

  const bitNet = new Int32Array(B);
  chip.nets.forEach((net, index) => { for (let k = 0; k < net.width; k++) bitNet[net.offset + k] = index; });
  const stamp = new Int32Array(N).fill(-1);
  const comb: Record<string, string[]> = Object.create(null);
  for (let oi = 0; oi < chip.outputs.length; oi++) {
    const outNet = chip.nets[chip.inputs.length + oi];
    const queue: number[] = [];
    for (let k = 0; k < outNet.width; k++) { stamp[outNet.offset + k] = oi; queue.push(outNet.offset + k); }
    const reached = new Set<number>();
    for (let q = 0; q < queue.length; q++) {
      const node = queue[q];
      if (node < B && chip.nets[bitNet[node]].kind === "in") reached.add(chip.nets[bitNet[node]].pinIndex);
      for (let e = rstart[node]; e < rstart[node + 1]; e++) {
        const p = radj[e];
        if (stamp[p] !== oi) { stamp[p] = oi; queue.push(p); }
      }
    }
    comb[chip.outputs[oi].name] = chip.inputs.filter((_, i) => reached.has(i)).map(pin => pin.name);
  }
  return { cycles, comb };
}

/** Turn a path of alternating net-bit and hub nodes into a cycle of net bits and the parts between them. */
function toCycle(nodes: number[], B: number, hubPart: number[]): CombCycle {
  // Edges only go bit -> hub -> bit, so rotate until the sequence starts with a net bit.
  let first = nodes.findIndex(n => n < B);
  if (first < 0) first = 0;
  const rotated = [...nodes.slice(first), ...nodes.slice(0, first)];
  const bits: number[] = [];
  const parts: number[] = [];
  for (let i = 0; i < rotated.length; i += 2) {
    bits.push(rotated[i]);
    parts.push(hubPart[rotated[i + 1] - B]);
  }
  // Start the report at the net driven by the earliest part of the loop, so it is stable and readable.
  let earliest = 0;
  for (let i = 1; i < parts.length; i++) if (parts[i] < parts[earliest]) earliest = i;
  const startAt = (earliest + 1) % bits.length;
  return {
    bits: [...bits.slice(startAt), ...bits.slice(0, startAt)],
    parts: [...parts.slice(startAt), ...parts.slice(0, startAt)],
  };
}
