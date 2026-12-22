export interface CellPin {
  name: string;
  net: string;
  output: boolean;
}

export interface MappedCell {
  id: string;
  type: string;
  pins: CellPin[];
}

export interface NetlistGraph {
  module: string;
  cells: MappedCell[];
  inputs: string[];
  outputs: string[];
}

const outputPins = new Set(["X", "Y", "Z", "ZN", "Q", "Q_N", "QN", "CO", "COUT", "SUM", "SOB", "SO"]);

/**
 * Whether a library cell stores a bit: the flip-flops and latches of SKY130, GF180, IHP and ASAP7. Delay cells (dly...),
 * clock gates (dlclkp) and fill cells begin with the same letters and store nothing.
 */
export function isRegister(type: string): boolean {
  const cell = type.replace(/^(?:.*__|sg13g2_|sg13cmos5l_)/i, "");
  return /^(?:s?e?df(?!ill)|dl[hlrx]|dhl|lat)/i.test(cell);
}

function normalizeNet(value: string): string {
  return value.trim().replace(/^\\/, "").trim();
}

function expandPorts(range: string | undefined, names: string): string[] {
  const baseNames = names.split(",").map((name) => normalizeNet(name)).filter(Boolean);
  if (!range) return baseNames;
  const bounds = range.match(/\[(\d+)\s*:\s*(\d+)\]/);
  if (!bounds) return baseNames;
  const first = Number(bounds[1]);
  const last = Number(bounds[2]);
  if (Math.abs(first - last) > 4096) return baseNames;
  return baseNames.flatMap((name) => Array.from({ length: Math.abs(first - last) + 1 }, (_, index) => `${name}[${Math.min(first, last) + index}]`));
}

export function parseMappedNetlist(source: string): NetlistGraph {
  const moduleName = source.match(/\bmodule\s+([^\s(]+)/)?.[1] ?? "design";
  const inputs: string[] = [];
  const outputs: string[] = [];
  const portPattern = /^\s*(input|output)\s+(?:(?:wire|reg|logic)\s+)?(\[[^\]]+\]\s*)?([^;]+);/gm;
  for (const match of source.matchAll(portPattern)) {
    const target = match[1] === "input" ? inputs : outputs;
    target.push(...expandPorts(match[2], match[3]));
  }

  const cells: MappedCell[] = [];
  const instancePattern = /^\s*([^\s();]+)\s+([^\s();]+)\s*\(([\s\S]*?)\);/gm;
  for (const match of source.matchAll(instancePattern)) {
    const pins: CellPin[] = [];
    for (const pin of match[3].matchAll(/\.([A-Za-z][\w$]*)\s*\(\s*([^)]*?)\s*\)/g)) {
      pins.push({ name: pin[1], net: normalizeNet(pin[2]), output: outputPins.has(pin[1].toUpperCase()) });
    }
    if (!pins.length || ["module", "input", "output", "wire", "assign"].includes(match[1])) continue;
    cells.push({ id: normalizeNet(match[2]), type: match[1], pins });
  }
  return { module: moduleName, cells, inputs: [...new Set(inputs)], outputs: [...new Set(outputs)] };
}

export interface SchematicNode {
  id: string;
  label: string;
  kind: "input" | "output" | "register" | "cell";
}

export interface SchematicEdge {
  from: string;
  to: string;
  net: string;
}

/** The most cells, inputs and outputs that are laid out as one picture. The layout runs in the window's own thread: 1,138 cells
 * stopped the whole window for minutes, and nobody could read the result. */
export const MAX_DRAWN = 150;

export interface Schematic { nodes: SchematicNode[]; edges: SchematicEdge[] }

/** The part of a schematic that a typed text shows. */
export interface FocusedSchematic extends Schematic {
  /** How many cells and how many nets (inputs and outputs too) have the text in their name. */
  cells: number;
  nets: number;
  /** The one name that is meant, when all around it was too much: the part is what is connected to it, and `around` is how much that is. */
  name?: string;
  around?: SchematicNode[];
}

const nameOf = (node: SchematicNode) => node.label.split("\n")[0];
const isCell = (node: SchematicNode) => node.kind === "cell" || node.kind === "register";

export function schematicConnections(netlist: NetlistGraph, includeControlNets = false): Schematic {
  const nodes: SchematicNode[] = [
    ...netlist.inputs.map((name) => ({ id: `input:${name}`, label: name, kind: "input" as const })),
    ...netlist.cells.map((cell) => ({
      id: `cell:${cell.id}`,
      label: `${cell.id}\n${cell.type.split("__").at(-1) ?? cell.type}`,
      kind: isRegister(cell.type) ? "register" as const : "cell" as const,
    })),
    ...netlist.outputs.map((name) => ({ id: `output:${name}`, label: name, kind: "output" as const })),
  ];
  const drivers = new Map<string, string>();
  for (const name of netlist.inputs) drivers.set(name, `input:${name}`);
  for (const cell of netlist.cells) {
    for (const pin of cell.pins.filter((item) => item.output)) drivers.set(pin.net, `cell:${cell.id}`);
  }
  const edges: SchematicEdge[] = [];
  const connect = (net: string, to: string) => {
    if (!includeControlNets && /^(clk|clock|rst|reset|rst_n|reset_n)$/i.test(net)) return;
    const from = drivers.get(net);
    if (from && from !== to) edges.push({ from, to, net });
  };
  for (const cell of netlist.cells) {
    for (const pin of cell.pins.filter((item) => !item.output)) connect(pin.net, `cell:${cell.id}`);
  }
  for (const name of netlist.outputs) connect(name, `output:${name}`);
  return { nodes, edges };
}

export function focusConnections(graph: Schematic, query: string): FocusedSchematic {
  const needle = query.trim().toLowerCase();
  if (!needle) return { ...graph, cells: 0, nets: 0 };
  const cells = new Set<string>(), nets = new Set<string>();
  const matches = new Set<string>();
  for (const node of graph.nodes) if (node.label.toLowerCase().includes(needle)) { matches.add(node.id); (isCell(node) ? cells : nets).add(nameOf(node)); }
  for (const edge of graph.edges) if (edge.net.toLowerCase().includes(needle)) { matches.add(edge.from); matches.add(edge.to); nets.add(edge.net); }
  const included = new Set(matches);
  for (const edge of graph.edges) {
    if (matches.has(edge.from)) included.add(edge.to);
    if (matches.has(edge.to)) included.add(edge.from);
  }
  const part = (ids: Set<string>): FocusedSchematic => ({
    nodes: graph.nodes.filter((node) => ids.has(node.id)),
    edges: graph.edges.filter((edge) => ids.has(edge.from) && ids.has(edge.to)),
    cells: cells.size, nets: nets.size,
  });
  if (included.size <= MAX_DRAWN) return part(included);
  // More of the name does not help when it is complete, or when nothing else has this text in it.
  const names = [...new Set([...cells, ...nets])];
  const name = names.find((item) => item.toLowerCase() === needle) ?? (names.length === 1 ? names[0] : undefined);
  if (name === undefined) return part(included);
  const own = new Set(graph.nodes.filter((node) => nameOf(node) === name).map((node) => node.id));
  const direct = new Set(own);
  for (const edge of graph.edges) if (edge.net === name || own.has(edge.from) || own.has(edge.to)) { direct.add(edge.from); direct.add(edge.to); }
  return { ...part(direct), name, around: graph.nodes.filter((node) => direct.has(node.id) && !own.has(node.id)) };
}
