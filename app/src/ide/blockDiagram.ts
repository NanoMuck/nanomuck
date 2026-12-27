import type { HierarchyNode } from "../types";

declare module "../types" { interface HierarchyNode {
  /** Each condition around it, with its branch. Of two blocks with different branches of one condition never more than one is built. */ under?: [condition: string, branch: string][];
  /** The branches of each case that has a default: one of them is always built. */ cases?: Record<string, string[]>;
  /** The outputs of the module that its own code drives. */ assigned?: string[];
} }

// One level of the design as a drawing: the blocks inside a module, from left to right in the way of the signals. All of it comes from the design index.

/** More blocks than this cannot be read on one sheet: the largest ones are shown, and the page says so. */
export const MOST_BLOCKS = 40;
/** A wire to more blocks than this (a clock, a reset) would cover the others: it is named and not drawn. Of a bus the same bits count. */
export const MOST_ENDS = 5;
export const INPUTS = "<inputs>", OUTPUTS = "<outputs>"; // the pins of the module itself; no instance can have such a name
export const WIDTH = 176;
const LOW = 52, WIRE = 16, GAP = 26, EDGE = 24;

export interface Box { id: string; node?: HierarchyNode; /** How many blocks are inside, at every depth. */ inside: number; x: number; y: number; h: number }
export interface Link { from: string; to: string; nets: string[]; /** It leads to the left, against the way of the others. */ back: boolean; /** The direction is not known: one end does not say what it does with the wire, or both drive it. What comes from an input of the module is known, and what goes to an output that nothing else drives. */ open: boolean; path: { x: number; y: number }[] }
export interface Diagram {
  boxes: Box[]; links: Link[]; everywhere: { net: string; blocks: number }[]; /** Blocks that drive and read the same bits themselves. */ selves: { id: string; nets: string[] }[];
  /** Wires with an arrow that is perhaps not there: which bits an end takes is a name in the code. */ guessed: string[];
  blocks: number; width: number; height: number;
}

/** Two instances of one name, in two branches of the code, have one path in the index. Here the later one gets a number behind it, so that every row,
 *  every box and all that is inside stays its own, and both get words that tell them apart. */
export function apart(node: HierarchyNode, path = node.path): HierarchyNode {
  const same = new Map<string, HierarchyNode[]>();
  for (const child of node.children) same.set(child.path, [...same.get(child.path) ?? [], child]);
  return { ...node, path, children: node.children.map((child) => {
    const twins = same.get(child.path)!, nth = twins.indexOf(child), own = child.branch && twins.every((one) => one === child || one.branch !== child.branch);
    const found = apart(child, `${path === node.path ? child.path : path + child.path.slice(node.path.length)}${nth ? `#${nth + 1}` : ""}`);
    return twins.length === 1 || own ? found : { ...found, branch: [child.branch, `line ${child.instantiatedAt}`].filter(Boolean).join(", ") };
  }) };
}
/** The path as the index has it. */
export const written = (path: string) => path.replace(/#\d+(?=\.|$)/g, "");

export const KIND_LABEL: Record<string, string> = { module: "module", macro: "hard macro", cell: "library cell", missing: "missing", recursive: "recursive" };
/** What a block is besides an ordinary one: its kind and its branch of the code, or nothing. */
export const markOf = ({ kind, branch }: HierarchyNode) => [kind !== "module" && (KIND_LABEL[kind] ?? kind), branch].filter(Boolean).join(", ");
/** The words on blocks of one name, none longer than `most`, so that they still differ: the end, the front or the middle is cut away. When that does not help, the long ones are counted. */
export function shortMarks(marks: readonly string[], most: number): string[] {
  const room = most - 1, half = Math.ceil(room / 2);
  const cuts: ((text: string, index: number) => string)[] = [(text) => `${text.slice(0, room)}…`, (text) => `…${text.slice(-room)}`, (text) => `${text.slice(0, half)}…${text.slice(half - room)}`, (_, index) => `${index + 1} of ${marks.length}`];
  let short: string[] = [];
  for (const cut of cuts) { short = marks.map((text, index) => text.length > most ? cut(text, index) : text); if (new Set(short).size === marks.length) break; }
  return short;
}
/** Why nothing is shown inside a block; null: there is nothing. `files`: the code of a block that the project builds on its own. */
export function unseen({ kind, truncated }: HierarchyNode, files: readonly string[] = []): string | null {
  if (kind === "missing") return "No source defines this module, so NanoMuck does not know what is inside. Add its file to the design sources.";
  if (kind === "macro" && files.length) return `This block is built on its own. Its code is in ${files.length > 1 ? `${files.slice(0, -1).join(", ")} and ` : ""}${files.at(-1)}.`;
  if (kind === "macro" || kind === "cell") return "This is a finished block. Its inside is not in your sources.";
  if (kind === "recursive") return "This module contains itself. Its blocks are drawn once, where it stands first.";
  if (kind === "module" ? truncated : kind !== "primitive") return truncated ? "The design has too many blocks, so NanoMuck does not list what is inside." : "NanoMuck lists only the blocks of modules, not what is inside this one.";
  return null;
}

/** A stretch of a wire, from its lowest bit to behind its highest one, as places on one line: an element of an array takes ROOM places. Without an
 *  index, or with a name in it, it is the whole wire. */
interface Stretch { from: number; to: number }
const ROOM = 2 ** 20, WHOLE: Stretch = { from: 0, to: Infinity };
function stretchOf(index: string): Stretch | null {
  const [, first, sign, second] = /^\s*(\d+)\s*(?:([+-]?:)\s*(\d+)\s*)?$/.exec(index) ?? [], a = Number(first), b = Number(second);
  if (first === undefined) return null;
  return !sign ? { from: a, to: a + 1 } : sign === "+:" ? { from: a, to: a + b } : sign === "-:" ? { from: a - b + 1, to: a + 1 } : { from: Math.min(a, b), to: Math.max(a, b) + 1 };
}
/** 3'd1 is 1; with an x or a z in it, it is no number. */
const sized = (_: string, base: string, digits: string) => /[xz]/i.test(digits) ? " " : ` ${parseInt(digits.replaceAll("_", ""), { b: 2, o: 8, d: 10, h: 16 }[base.toLowerCase()]) || 0} `;
/** The wires in an expression and the bits that it takes: {a, bus[3:0]} has a and four bits of bus. Of an interface or a struct it is the whole, req of req.addr. */
function partsIn(expression: string): (Stretch & { net: string; /** Counted upwards, [0:3]. */ up: boolean; /** Some bits of it, but which ones is not known. */ some: boolean })[] {
  let text = expression.replace(/"(?:\\.|[^"\\])*"/g, " ").replace(/(?:\b\d[\d_]*\s*)?'s?([bodh])\s*([\da-fxz_]+)/gi, sized).replace(/(?<![\w$])[`$]\w+/g, " ? ");
  for (let before = ""; before !== text;) { before = text; text = text.replace(/\[([^[\]]*)\]/g, (_, index: string) => index.includes("‹") ? "‹?›" : `‹${index}›`); }
  return [...text.matchAll(/(\\[^\s‹,{}()]+|\.\s*[A-Za-z_][\w$]*|(?<![\w$])[A-Za-z_][\w$]*)((?:\s*‹[^›]*›)*)/g)].filter(([, net]) => !net.startsWith(".")).map(([, net, indexes]) => {
    const [first, second, ...rest] = [...indexes.matchAll(/‹([^›]*)›/g)].map(([, index]) => index), row = first === undefined ? null : stretchOf(first), bits = row && row.to - row.from === 1 && second !== undefined ? stretchOf(second) : null;
    const [low, high] = /^\s*(\d+)\s*:\s*(\d+)\s*$/.exec((bits ? second : first) ?? "")?.slice(1).map(Number) ?? [0, 0];
    return { net, up: low < high, some: first !== undefined && !row || second !== undefined && !bits || rest.some((index) => !stretchOf(index)), ...!row ? WHOLE : bits ? { from: row.from * ROOM + bits.from, to: row.from * ROOM + bits.to } : { from: row.from * ROOM, to: row.to * ROOM } };
  });
}
export const wiresIn = (expression: string) => [...new Set(partsIn(expression).map(({ net }) => net))];
function called(net: string, { from, to }: Stretch, up: boolean): string {
  const index = (a: number, b: number) => b - a === 1 ? `[${a}]` : up ? `[${a}:${b - 1}]` : `[${b - 1}:${a}]`, row = Math.floor(from / ROOM);
  if (to === Infinity) return net;
  return from % ROOM === 0 && to % ROOM === 0 ? net + index(row, to / ROOM) : `${net}[${row}]${to < (row + 1) * ROOM ? index(from % ROOM, to % ROOM) : ""}`;
}

function countInside(node: HierarchyNode): number {
  let count = 0;
  for (const rest = [...node.children]; rest.length;) { const next = rest.pop()!; count += 1; for (const child of next.children) rest.push(child); }
  return count;
}

/** A place where a wire meets a block. One block can drive one bit of a bus and read another one. */
interface End extends Stretch { id: string; way: "drives" | "reads" | "open"; up: boolean; some: boolean }
/** Two ends in one piece do meet, unless one takes bits that are not known and the other one not all that these can be. */
const covers = (a: End, b: End) => !a.some && a.from <= b.from && a.to >= b.to, meet = (a: End, b: End) => !a.some && !b.some || covers(a, b) || covers(b, a);
/** Every wire of this level with its ends. */
function wires(module: HierarchyNode, blocks: readonly HierarchyNode[]): Map<string, End[]> {
  const nets = new Map<string, End[]>();
  const add = (net: string, end: End) => nets.get(net)?.push(end) ?? nets.set(net, [end]);
  for (const { name, direction } of module.ports ?? []) add(name, { ...WHOLE, up: false, some: false, ...direction === "output" ? { id: OUTPUTS, way: "reads" } : { id: INPUTS, way: direction === "input" ? "drives" : "open" } });
  for (const { path, ports = [], connections } of blocks) {
    const known = new Map(ports.map((port) => [port.name, port.direction]));
    const given = Object.entries(connections).filter(([port]) => port !== "*");
    const all = "*" in connections ? [...given, ...ports.filter(({ name }) => !Object.hasOwn(connections, name)).map(({ name }) => [name, name])] : given;
    for (const [port, expression] of all) for (const { net, ...bits } of partsIn(expression)) add(net, { ...bits, id: path, way: known.get(port) === "output" ? "drives" : known.get(port) === "input" ? "reads" : "open" });
  }
  return nets;
}
/** A wire cut where an end begins or stops: in each piece all ends hold the same bits. */
function pieces(ends: readonly End[]): (Stretch & { ends: End[] })[] {
  const cuts = [...new Set(ends.flatMap(({ from, to }) => [from, to]))].sort((a, b) => a - b), begin = new Map<number, End[]>();
  if (cuts.length === 2) return [{ from: cuts[0], to: cuts[1], ends: [...ends] }];
  for (const end of ends) begin.get(end.from)?.push(end) ?? begin.set(end.from, [end]);
  let here: End[] = [];
  return cuts.slice(0, -1).map((from, index) => { here = [...here.filter(({ to }) => to > from), ...begin.get(from) ?? []]; return { from, to: cuts[index + 1], ends: here }; });
}
/** A piece behind the last one of the list makes that one longer. */
const longer = (list: Stretch[], { from, to }: Stretch) => { const last = list.at(-1); if (last?.to === from) last.to = to; else list.push({ from, to }); };

type Under = NonNullable<HierarchyNode["under"]>;
/** Whether more than MOST_ENDS of these blocks can be built at once. It takes each branch of a condition in turn, first of the one that most blocks have; after many tries it says yes. */
function crowd(blocks: readonly Under[]): boolean {
  let tries = 300;
  const more = (rest: readonly Under[]): boolean => {
    if (rest.length <= MOST_ENDS) return false;
    if (rest.filter((one) => !one.length).length > MOST_ENDS || !tries--) return true;
    const times = new Map<string, number>(); for (const one of rest) for (const [key] of one) times.set(key, (times.get(key) ?? 0) + 1);
    const [most] = [...times].reduce((a, b) => b[1] > a[1] ? b : a), branch = (one: Under) => one.find(([key]) => key === most)?.[1];
    return [...new Set(rest.map(branch))].some((taken) => taken !== undefined && more(rest.filter((one) => [undefined, taken].includes(branch(one))).map((one) => one.filter(([key]) => key !== most))));
  };
  return more(blocks);
}

/** The layer of each block: behind all blocks whose wires it reads. A wire that closes a circle does not count. */
function layersOf(ids: readonly string[], links: readonly Link[]): Map<string, number> {
  const next = new Map(ids.map((id) => [id, links.filter(({ from, to }) => from === id && to !== id)])), state = new Map<string, "open" | "done">(), order: string[] = [];
  const visit = (id: string) => {
    state.set(id, "open");
    for (const link of next.get(id) ?? []) { if (state.get(link.to) === "open") link.back = true; else if (next.has(link.to) && !state.has(link.to)) visit(link.to); }
    state.set(id, "done"); order.unshift(id);
  };
  const read = new Set(links.filter(({ from }) => from !== INPUTS).map(({ to }) => to));
  for (const id of [...ids.filter((one) => !read.has(one)), ...ids]) if (!state.has(id)) visit(id); // from where the signals begin
  const layer = new Map(ids.map((id) => [id, 1]));
  for (const id of order) for (const { to, back } of next.get(id)!) if (!back && layer.has(to)) layer.set(to, Math.max(layer.get(to)!, layer.get(id)! + 1));
  return layer;
}

/** `gap`: the room between two columns; the names of the wires need more. */
export function blockDiagram(module: HierarchyNode, gap = 84): Diagram {
  if (new Set(module.children.map(({ path }) => path)).size < module.children.length) module = apart(module);
  const sizes = new Map(module.children.map((node) => [node, countInside(node)]));
  const largest = new Set([...module.children].sort((a, b) => sizes.get(b)! - sizes.get(a)! || (b.ports?.length ?? 0) - (a.ports?.length ?? 0)).slice(0, MOST_BLOCKS));
  const blocks = module.children.filter((node) => largest.has(node)), everywhere: Diagram["everywhere"] = [], pairs = new Map<string, Link>(), selves = new Map<string, string[]>(), guessed = new Set<string>();
  const shown = new Set([INPUTS, OUTPUTS, ...blocks.map(({ path }) => path)]), conditions = new Map(module.children.map(({ path, under }) => [path, under])), under = (id: string): Under => conditions.get(id) ?? [];
  /** The two stand in different branches of one condition. */
  const never = (a: string, b: string) => under(a).some(([key, branch]) => under(b).some(([other, taken]) => other === key && taken !== branch));
  /** The conditions of a block, with those that each copy of a loop chooses for itself as "#5" and "yes": "#5 yes" and "#5 no" can both be there, and one of them always is. */
  const plain = (id: string): Under => under(id).map(([key, branch]) => branch ? [key, branch] : [key.split(" ")[0], key.slice(key.indexOf(" ") + 1)]);
  /** Whenever the two others are there, one of these is too. It takes each branch of a condition in turn; after many tries it says no. */
  const covered = (ones: readonly string[], a: string, b: string) => {
    const known = [...plain(a), ...plain(b)], rest = ones.map((one) => plain(one).filter(([key, branch]) => !known.some(([other, taken]) => other === key && taken === branch))); let tries = 300;
    const all = (left: readonly Under[]): boolean => {
      if (left.some((one) => !one.length)) return true;
      if (!left.length || !tries--) return false;
      const [[key]] = left[0];
      return (Object.hasOwn(module.cases ?? {}, key) ? module.cases![key] : ["yes", "no"]).every((branch) => all(left.filter((one) => one.every(([other, taken]) => other !== key || taken === branch)).map((one) => one.filter(([other]) => other !== key))));
    };
    return all(rest.filter((one) => !one.some(([key]) => known.some(([other]) => other === key)))); // without those of the other branches
  };
  for (const [net, ends] of wires(module, module.children)) {
    const up = ends.some((end) => end.up), whole = new Set(ends.filter(({ to }) => to === Infinity).map(({ id }) => id));
    const crowded: (Stretch & { ids: Set<string> })[] = [], tied = new Map<string, { from: string; to: string; unsaid: boolean; bits: Stretch[] }>();
    for (const piece of pieces(ends)) {
      const ids = new Set(piece.ends.map(({ id }) => id)); ids.delete(INPUTS); ids.delete(OUTPUTS);
      if (ids.size > MOST_ENDS && crowd([...ids].map(under))) { const last = crowded.at(-1); if (last?.to === piece.from) { last.to = piece.to; for (const id of ids) last.ids.add(id); } else crowded.push({ from: piece.from, to: piece.to, ids }); continue; }
      const of = (way: End["way"]) => new Set(piece.ends.filter((end) => end.way === way).map(({ id }) => id));
      const drives = of("drives"), reads = of("reads"), open = [...of("open")].filter((id) => !drives.has(id) && !reads.has(id));
      const from = [...drives, ...open].filter((id) => shown.has(id)), to = [...reads, ...open].filter((id) => shown.has(id));
      /** The wire goes to an output of the module, and nothing else can drive it. */
      const sole = (a: string) => reads.has(OUTPUTS) && !module.assigned?.includes(net) && [...drives, ...open].every((one) => one === a || never(one, a));
      for (const a of from) for (const end of to) {
        if (never(a, end)) continue;
        // A block whose pins nobody names stands in for the driver, unless one of the drivers, or such a block before it, is there each time.
        if (open.includes(a) && (a === end || covered([...drives], a, end) || from.slice(0, from.indexOf(a)).some((one) => covered([one], a, end)))) continue;
        if (a === end) { if (selves.get(a)?.at(-1) !== net) selves.set(a, [...selves.get(a) ?? [], net]); continue; }
        const both = drives.has(end) && reads.has(a); // each of the two drives and reads it: which one is first is not in the text
        if (both && from.indexOf(end) < from.indexOf(a)) continue;
        const b = end === INPUTS ? OUTPUTS : end, key = `${a}\n${b}`, tie = tied.get(key) ?? tied.set(key, { from: a, to: b, unsaid: true, bits: [] }).get(key)!;
        if (!piece.ends.some((one) => one.id === a && one.way !== "reads" && piece.ends.some((other) => other.id === end && other.way !== "drives" && meet(one, other)))) guessed.add(net);
        tie.unsaid &&= both || open.includes(a) && !sole(a) || a !== INPUTS && open.includes(end); longer(tie.bits, piece);
      }
    }
    for (const { ids, ...bits } of crowded) everywhere.push({ net: called(net, bits, up), blocks: ids.size });
    for (const [key, { from, to, unsaid, bits }] of tied) {
      const link = pairs.get(key) ?? pairs.set(key, { from, to, nets: [], back: false, open: true, path: [] }).get(key)!;
      link.nets.push(...whole.has(from) || whole.has(to) ? [net] : bits.map((one) => called(net, one, up))); link.open &&= unsaid;
    }
  }
  const links = [...pairs.values()].filter(({ from, to }) => from !== OUTPUTS && from !== to), tall = new Map(blocks.map((one) => [one.path, markOf(one) ? LOW + WIRE : LOW]));
  const layer = layersOf(blocks.map(({ path }) => path), links), tied = new Set(links.flatMap(({ from, to }) => [from, to]));
  const last = Math.max(1, ...blocks.filter(({ path }) => tied.has(path)).map(({ path }) => layer.get(path)!)) + 1;
  layer.set(INPUTS, 0); layer.set(OUTPUTS, last);
  for (const link of links) if (link.from !== INPUTS && link.to !== OUTPUTS) link.back = layer.get(link.from)! >= layer.get(link.to)!;

  // The columns: blocks, and a narrow place in each column that a long wire passes, so that no wire runs under a block.
  const columns: { id: string; h: number }[][] = Array.from({ length: last + 1 }, () => []), ways = new Map<Link, string[]>(), sides = new Map<string, number>();
  for (const link of links) {
    const [a, b] = link.back ? [link.to, link.from] : [link.from, link.to], way = [a];
    for (let at = layer.get(a)! + 1; at < layer.get(b)!; at += 1) { const id = `${links.indexOf(link)}@${at}`; columns[at].push({ id, h: WIRE }); way.push(id); }
    ways.set(link, [...way, b]);
    for (const side of [`${a}>`, `>${b}`]) sides.set(side, (sides.get(side) ?? 0) + 1);
  }
  for (const id of [INPUTS, ...blocks.map(({ path }) => path), OUTPUTS]) if (tied.has(id)) columns[layer.get(id)!].push({ id, h: Math.max(tall.get(id) ?? LOW, WIRE * (Math.max(sides.get(`${id}>`) ?? 0, sides.get(`>${id}`) ?? 0) + 1)) });
  // Each one goes to the middle of its neighbours in the column before, then behind, a few times: fewer wires cross.
  const middle = new Map<string, number>(), before = new Map<string, string[]>(), behind = new Map<string, string[]>();
  const beside = (map: Map<string, string[]>, id: string, other: string) => map.get(id)?.push(other) ?? map.set(id, [other]);
  for (const way of ways.values()) way.slice(1).forEach((id, index) => { beside(before, id, way[index]); beside(behind, way[index], id); });
  const place = (column: { id: string; h: number }[]) => { let y = -column.reduce((sum, { h }) => sum + h + GAP, -GAP) / 2; for (const { id, h } of column) { middle.set(id, y + h / 2); y += h + GAP; } };
  columns.forEach(place);
  for (let turn = 0; turn < 6; turn += 1) for (const column of turn % 2 ? [...columns].reverse() : columns) {
    const wish = new Map(column.map(({ id }) => { const near = (turn % 2 ? behind : before).get(id) ?? [id]; return [id, near.reduce((sum, one) => sum + middle.get(one)!, 0) / near.length]; }));
    column.sort((a, b) => wish.get(a.id)! - wish.get(b.id)!); place(column);
  }
  const top = Math.min(0, ...columns.flat().map(({ id, h }) => middle.get(id)! - h / 2)), low = Math.max(0, ...columns.flat().map(({ id, h }) => middle.get(id)! + h / 2)) - top + EDGE;
  const node = new Map(blocks.map((one) => [one.path, one])), first = columns[0].length ? 0 : 1, left = (at: number) => EDGE + (at - first) * (WIDTH + gap);
  const box = (id: string, x: number, y: number, h: number): Box => ({ id, node: node.get(id), inside: node.has(id) ? sizes.get(node.get(id)!)! : 0, x, y, h });
  const boxes = columns.flatMap((column, at) => column.filter(({ id }) => tied.has(id)).map(({ id, h }) => box(id, left(at), middle.get(id)! - h / 2 - top + EDGE, h)));
  // Blocks without a wire of their own stand below, side by side.
  const alone = blocks.filter(({ path }) => !tied.has(path)), across = Math.max(3, last - 1), below = boxes.length ? low + GAP : EDGE, high = Math.max(...alone.map(({ path }) => tall.get(path)!));
  alone.forEach(({ path }, index) => boxes.push(box(path, EDGE + (index % across) * (WIDTH + GAP), below + Math.floor(index / across) * (high + GAP), tall.get(path)!)));

  // Every wire has a place of its own at the side of a block, in the order of its other end.
  const whole = new Map(boxes.map((one) => [one.id, one])), y = (id: string) => middle.get(id)! - top + EDGE;
  const at = (id: string, side: "right" | "left", link: Link) => {
    const other = (one: Link) => { const way = ways.get(one)!; return y(side === "right" ? way[1] : way.at(-2)!); }, { x, y: high, h } = whole.get(id)!;
    const all = links.filter((one) => ways.get(one)!.at(side === "right" ? 0 : -1) === id).sort((a, b) => other(a) - other(b));
    return { x: side === "right" ? x + WIDTH : x, y: high + h * (all.indexOf(link) + 1) / (all.length + 1) };
  };
  for (const link of links) {
    const way = ways.get(link)!, a = layer.get(way[0])!;
    link.path = [at(way[0], "right", link), ...way.slice(1, -1).flatMap((id, index) => [{ x: left(a + 1 + index), y: y(id) }, { x: left(a + 1 + index) + WIDTH, y: y(id) }]), at(way.at(-1)!, "left", link)];
  }
  return { boxes, links, everywhere: everywhere.sort((a, b) => b.blocks - a.blocks), selves: [...selves].map(([id, nets]) => ({ id, nets })), guessed: [...guessed], blocks: module.children.length,
    width: Math.max(...boxes.map(({ x }) => x + WIDTH), 0) + EDGE, height: Math.max(...boxes.map((one) => one.y + one.h), low) + EDGE };
}
