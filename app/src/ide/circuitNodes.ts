import { distance } from "./settingPaths";

/** What the text of a circuit says about the names that a signal can have. A file that it includes is not read. */
export interface CircuitNames {
  /** The nodes and the voltage sources that stand in it for certain, outside of every .subckt: as ngspice compares them, and as they are written. */
  nodes: ReadonlyMap<string, string>; sources: ReadonlyMap<string, string>;
  /** Every word of it: what is no word of it is no node of it. */
  words: ReadonlySet<string>;
  /** It includes other files, and they can bring more. */
  open: boolean;
}

/** How many words behind the name of a part are nodes for certain. A part of another letter proves nothing. */
const NODES: Record<string, number> = { r: 2, c: 2, l: 2, v: 2, i: 2, d: 2, b: 2, e: 2, f: 2, g: 2, h: 2, s: 2, w: 2, j: 3, q: 3, z: 3, m: 4, t: 4 };
const GROUND = ["0", "gnd"];

/** Reads a circuit as the service does (adapters/spice_deck.py): continued lines as one, without remarks. */
export function circuitNames(text: string): CircuitNames {
  const lines: string[] = [];
  text.replace(/^\uFEFF/, "").split(/\r?\n/).map(line => line.split(/;|\$(?:\s|$)/)[0]!.trim()).filter(Boolean).forEach((line, at) => {
    if (at && line.startsWith("+")) lines[lines.length - 1] += ` ${line.slice(1)}`;
    else if (!line.startsWith("*")) lines.push(line);
    else if (!at) lines.push(""); // the title
  });
  const nodes = new Map<string, string>(), sources = new Map<string, string>(), words = new Set<string>();
  let block = 0, choice = 0, commands = false, ended = false, open = false;
  lines.forEach((line, at) => {
    for (const word of line.toLowerCase().match(/\w+/g) ?? []) words.add(word);
    const [name = "", ...rest] = line.split(/\s+(?:params:|\S+\s*=)/i)[0]!.split(/\s+/), command = name.toLowerCase();
    if (/^\.(inc|lib)/.test(command)) open = true;
    else if (command === ".subckt") block++;
    else if (command === ".ends") block--;
    else if (command === ".if") choice++;
    else if (command === ".endif") choice--;
    else if (command === ".control") commands = true;
    else if (command === ".endc") commands = false;
    else if (command === ".end") ended = true;
    // The first line is the title for ngspice, also when it looks like a part.
    if (!at || block > 0 || choice > 0 || commands || ended) return;
    for (const node of rest.slice(0, command.startsWith("x") ? -1 : NODES[command[0]!] ?? 0)) if (/^\w+$/.test(node) && !GROUND.includes(node.toLowerCase())) nodes.set(node.toLowerCase(), node);
    if (/^v\w+$/.test(command)) sources.set(command, name);
  });
  return { nodes, sources, words, open };
}

/** The name that a person most likely meant. */
function near(typed: string, names: ReadonlyMap<string, string>): string | undefined {
  const holds = (long: string, short: string) => short.length > 2 && long.includes(short);
  return [...names].map(([name, written]) => ({ written, off: holds(name, typed) || holds(typed, name) ? 1 : distance(typed, name), most: Math.max(typed.length, name.length) / 2 }))
    .filter(one => one.off <= 2 && one.off < one.most).sort((a, b) => a.off - b.off)[0]?.written;
}

/** Whether the circuit has what this signal, v(node) or i(source), names: "yes" and "no" only when its text proves it. */
export function inCircuit(signal: string, circuit: CircuitNames | null | undefined): { has: "yes" | "no" | "unsure"; /** The signal that was meant, when there is none of this name. */ instead?: string } {
  const [, kind, name] = /^([vi])\((\w+)\)$/i.exec(signal) ?? [], typed = name?.toLowerCase();
  if (!circuit || !kind || !typed) return { has: "unsure" };
  const known = kind.toLowerCase() === "v" ? circuit.nodes : circuit.sources;
  if (known.has(typed)) return { has: "yes" };
  if (circuit.open || circuit.words.has(typed) || GROUND.includes(typed)) return { has: "unsure" };
  const instead = near(typed, known);
  return { has: "no", ...(instead ? { instead: `${kind}(${instead})` } : {}) };
}
