import { describe, expect, it } from "vitest";
import type { HierarchyNode } from "../types";
import { apart, blockDiagram, INPUTS, MOST_BLOCKS, OUTPUTS, shortMarks, unseen, WIDTH, wiresIn, written, type Diagram } from "./blockDiagram";

type Port = [name: string, direction: string];
const block = (path: string, ports: Port[], connections: Record<string, string>, children: HierarchyNode[] = []): HierarchyNode => ({ instance: path.split(".").at(-1)!, module: `m_${path}`, path, kind: "module",
  connections, params: {}, generated: false, instantiatedAt: 1, children, ports: ports.map(([name, direction]) => ({ name, direction, range: "" })) });
const top = (ports: Port[], children: HierarchyNode[]) => block("top", ports, {}, children);
/** A block that reads one wire or more and drives one. */
const stage = (name: string, reads: string, drives: string) => block(`top.${name}`, [["a", "input"], ["y", "output"]], { a: reads, y: drives });
const said = ({ links }: Diagram) => links.map(({ from, to, nets }) => `${from.replace("top.", "")} ${to.replace("top.", "")} ${nets.join(",")}`).sort();
const x = (diagram: Diagram, id: string) => diagram.boxes.find((box) => box.id === `top.${id}`)!.x;
/** Two boxes over each other, and a wire that runs under a box. */
function faults({ boxes, links }: Diagram): string[] {
  const over = boxes.flatMap((a, index) => boxes.slice(index + 1).filter((b) => a.x < b.x + WIDTH && b.x < a.x + WIDTH && a.y < b.y + b.h && b.y < a.y + a.h).map((b) => `${a.id} over ${b.id}`));
  const under = links.flatMap(({ from, to, path }) => path.slice(1).flatMap((end, index) => { const start = path[index]; return start.y === end.y ? boxes.filter((box) => box.x < end.x && start.x < box.x + WIDTH && start.y > box.y && start.y < box.y + box.h).map((box) => `${from}-${to} under ${box.id}`) : []; }));
  return [...over, ...under];
}

describe("the wires of an expression", () => {
  it.each([["clk", ["clk"]], ["{a, bus[3:0], ~b}", ["a", "bus", "b"]], ["8'hFF", []], ["{4'b10x1, sum[i+1]}", ["sum"]], ["req.addr", ["req"]], ["$signed(a) + `WIDE", ["a"]], ["sel==3'd1?a:b", ["sel", "a", "b"]], ["'0", []], ["", []], ["mem[idx[2:0]]", ["mem"]], ["a1 & a1", ["a1"]], ["32'd12 ? x : y", ["x", "y"]], ["{c[1],c[2]}", ["c"]], ["\\u.q[3] ", ["\\u.q"]], ["m[1].d[3:0]", ["m"]], ["mem[a[0]+b[1]]", ["mem"]], ["n$1", ["n$1"]]])("%s", (text, names) => {
    expect(wiresIn(text)).toEqual(names);
  });
});

describe("the block diagram", () => {
  it("ties the output of a block to the inputs that read it, and the module's pins to their blocks", () => {
    const diagram = blockDiagram(top([["in", "input"], ["out", "output"]], [stage("c", "mid2", "out"), stage("a", "in", "mid"), stage("b", "{mid, in}", "mid2[3:0]")]));
    expect(said(diagram)).toEqual([`${INPUTS} a in`, `${INPUTS} b in`, "a b mid", "b c mid2", `c ${OUTPUTS} out`]);
    expect([x(diagram, "a") < x(diagram, "b"), x(diagram, "b") < x(diagram, "c")]).toEqual([true, true]); // from left to right, whatever the order in the file
    expect(diagram.links.some(({ back, open }) => back || open)).toBe(false);
    expect(faults(diagram)).toEqual([]);
  });

  it("a circle of wires ends, and the wire that goes back says so", () => {
    const diagram = blockDiagram(top([["in", "input"]], [stage("a", "{in, loop}", "p"), stage("b", "p", "q"), stage("c", "q", "loop")]));
    expect(diagram.links.filter(({ back }) => back).map(({ from, to }) => [from, to])).toEqual([["top.c", "top.a"]]);
    expect(faults(diagram)).toEqual([]);
  });

  it("follows .* and a block without known ports, whose direction stays open", () => {
    const diagram = blockDiagram(top([], [block("top.a", [["data", "output"], ["sel", "input"]], { "*": "", sel: "pick" }), block("top.b", [["data", "input"]], { "*": "" }), { ...block("top.ram", [], { D: "data", X: "loose", "#0": "1'b1" }), kind: "missing" }]));
    expect(said(diagram)).toEqual(["a b data", "a ram data"]);
    expect(diagram.links.map(({ to, open }) => [to, open])).toEqual(expect.arrayContaining([["top.b", false], ["top.ram", true]]));
  });

  it.each(["constructor", "toString", "valueOf"])("a pin can have the name %s, which every object of JavaScript has too", (name) => {
    expect(said(blockDiagram(top([], [block("top.a", [[name, "output"]], { "*": "" }), block("top.b", [[name, "input"]], { "*": "" })])))).toEqual([`a b ${name}`]);
  });

  /** The connections as the index writes them (tests/daemon/test_design_hierarchy.py). */
  const adder = (bits: number) => top([["a", "input"], ["b", "input"], ["cin", "input"], ["sum", "output"]], Array.from({ length: bits }, (_, i) => block(`top.fa${i}`, [["a", "input"], ["b", "input"], ["cin", "input"], ["sum", "output"], ["cout", "output"]], { a: `a[${i}]`, b: `b[${i}]`, cin: `c[${i}]`, sum: `sum[${i}]`, cout: `c[${i + 1}]` })));
  it.each([4, 8, 12])("a chain of %i blocks over one bus is a chain: each bit ties only its own blocks", (bits) => {
    const diagram = blockDiagram(adder(bits)), each = Array.from({ length: bits }, (_, i) => i);
    expect(said(diagram)).toEqual([...each.map((i) => `${INPUTS} fa${i} a,b`), ...each.slice(1).map((i) => `fa${i - 1} fa${i} c[${i}]`), ...each.map((i) => `fa${i} ${OUTPUTS} sum`)].sort());
    expect(diagram.everywhere).toEqual([]);
    expect(diagram.links.some(({ back, open }) => back || open)).toBe(false);
    for (const i of each.slice(1)) expect(x(diagram, `fa${i}`)).toBeGreaterThan(x(diagram, `fa${i - 1}`));
    expect(faults(diagram)).toEqual([]);
  });

  it("a number with its size in the brackets is that number", () => {
    const chain = blockDiagram(top([], [stage("f0", "c[3'd0]", "c[3'd1]"), stage("f1", "c[ 'h1 ]", "c[4'b0_010]"), stage("f2", "c[8'o2]", "c[2'D3:2'd3]"), stage("f3", "c[3]", "")]));
    expect(said(chain)).toEqual(["f0 f1 c[1]", "f1 f2 c[2]", "f2 f3 c[3]"]);
    expect([chain.links.some(({ open }) => open), chain.selves, chain.guessed]).toEqual([false, [], []]);
    expect(blockDiagram(top([], [stage("a", "", "c[2'b1x]"), stage("b", "c[3]", "")])).guessed).toEqual(["c"]); // which bit that is stays open
  });

  it("two drivers of different halves of a bus go only to the blocks that read their half", () => {
    const makers = [stage("low", "", "data[3:0]"), stage("high", "", "data[7:4]")];
    expect(said(blockDiagram(top([], [...makers, stage("lowuser", "data[3:0]", ""), stage("all", "data", ""), stage("middle", "{data[5:2], data[7]}", ""), stage("one", "data[4]", "")])))).toEqual([
      "high all data", "high middle data[5:4],data[7]", "high one data[4]", "low all data", "low lowuser data[3:0]", "low middle data[3:2]"]);
    expect(said(blockDiagram(top([], [stage("low", "", "data[0:3]"), stage("high", "", "data[4 +: 4]"), stage("a", "data[1:2]", ""), stage("b", "data[7 -: 2]", "")])))).toEqual(["high b data[6:7]", "low a data[1:2]"]);
    // A name in the second brackets is seen too, unless the other end takes the whole element.
    const rows = (reads: string) => blockDiagram(top([], [stage("low", "", "m[1][LO]"), stage("high", "", "m[1][HI]"), stage("other", "", "m[2][LO]"), stage("a", reads, "")]));
    for (const [reads, ends, guessed] of [["m[1][LO]", ["high a m[1]", "low a m[1]"], ["m"]], ["m[1][3]", ["high a m[1][3]", "low a m[1][3]"], ["m"]], ["m[1]", ["high a m[1]", "low a m[1]"], []], ["m", ["high a m", "low a m", "other a m"], []], ["m[1][3][K]", ["high a m[1][3]", "low a m[1][3]"], ["m"]]] as const) expect([said(rows(reads)), rows(reads).guessed]).toEqual([ends, guessed]);
    // An element of an array, and a part of it.
    expect(said(blockDiagram(top([], [stage("low", "", "m[1][3:0]"), stage("high", "", "m[1][7:4]"), stage("other", "", "m[2]"), stage("a", "m[1][3:0]", ""), stage("b", "m[1]", ""), stage("c", "m[2][5]", "")])))).toEqual(["high b m[1][7:4]", "low a m[1][3:0]", "low b m[1][3:0]", "other c m[2][5]"]);
  });

  it("a bus that many blocks share is named with the bits that they share, and the rest is drawn", () => {
    const users = (bits: string) => Array.from({ length: 6 }, (_, index) => stage(`u${index}`, bits, ""));
    const part = blockDiagram(top([], [stage("maker", "", "data"), ...users("data[3:0]"), stage("high", "data[7:4]", "")]));
    expect(part.everywhere).toEqual([{ net: "data[3:0]", blocks: 7 }]);
    expect(said(part)).toEqual(["maker high data"]);
    for (const bits of ["data", "data[i]"]) expect(blockDiagram(top([], [stage("maker", "", "data"), ...users(bits), stage("high", "data[7:4]", "")]))).toMatchObject({ links: [], everywhere: [{ net: "data", blocks: 8 }] });
  });

  it("a name in the index can be any bit: such a block counts for the whole bus, and a block that drives and reads it says so", () => {
    const loop = { ...block("top.fa", [["cin", "input"], ["cout", "output"]], { cin: "c[i]", cout: "c[i+1]" }), generated: true };
    const diagram = blockDiagram(top([], [stage("first", "", "c[0]"), loop, stage("last", "c[4]", ""), stage("wide", "c[`HI:0]", "")]));
    expect(said(diagram)).toEqual(["fa last c", "fa wide c", "first fa c", "first wide c"]);
    expect(diagram.selves).toEqual([{ id: "top.fa", nets: ["c"] }]);
    expect(diagram.guessed).toEqual(["c"]); // c[4] can be another bit than the one that fa drives
    const sure = blockDiagram(top([["a", "input"]], [stage("one", "a[i]", "p[i]"), stage("two", "{a[i], p}", "q[1]"), stage("three", "q[1:0]", "")]));
    expect([said(sure), sure.guessed]).toEqual([[`${INPUTS} one a`, `${INPUTS} two a`, "one two p", "two three q[1]"], []]);
    // Which of the two comes first is not in the text: a line without an arrow.
    const unsaid = blockDiagram(top([], [stage("u0", "c[N]", "c[N+1]"), stage("u1", "c[N+1]", "c[N+2]")]));
    expect(unsaid.links).toMatchObject([{ from: "top.u0", to: "top.u1", nets: ["c"], open: true }]);
    // A macro whose ports no source names: what comes in at an input of the module goes to it all the same.
    const ram = block("top.ram", [], { a: "addr", io: "pad", q: "data" }), macro = blockDiagram(top([["addr", "input"], ["pad", "inout"]], [ram]));
    expect([said(macro), macro.links[0]!.open]).toEqual([[`${INPUTS} ram addr,pad`], false]);
    expect(blockDiagram(top([["pad", "inout"]], [ram])).links.map(({ open }) => open)).toEqual([true]);
    // The same behind the outputs, unless something else can drive them: another such block, or the code of the module.
    const goes = (blocks: HierarchyNode[], assigned: string[] = []) => blockDiagram({ ...top([["q", "output"], ["pad", "inout"]], blocks), assigned }).links.map(({ from, to, nets, open }) => [from.replace("top.", ""), to.replace("top.", ""), nets.join(), open]);
    const probe = block("top.probe", [], { x: "q" });
    expect(goes([{ ...ram, connections: { q: "q" } }])).toEqual([["ram", OUTPUTS, "q", false]]);
    expect(goes([{ ...ram, connections: { q: "q" } }], ["q"])).toEqual([["ram", OUTPUTS, "q", true]]);
    expect(goes([{ ...ram, connections: { q: "q" } }, probe])).toEqual([["ram", OUTPUTS, "q", true], ["ram", "probe", "q", true]]);
    expect(goes([{ ...ram, connections: { io: "pad" } }])).toEqual([[INPUTS, "ram", "pad", true]]);
    // What it drives alone goes the same way to a block that reads it, and nowhere else.
    const reader = stage("reader", "q", "z"), alone = { ...ram, connections: { q: "q" } };
    expect(goes([alone, reader])).toEqual([["ram", OUTPUTS, "q", false], ["ram", "reader", "q", false]]);
    expect(goes([alone, reader], ["q"])).toEqual([["ram", OUTPUTS, "q", true], ["ram", "reader", "q", true]]);
    expect(goes([alone, reader, probe]).map(([, to, , open]) => [to, open])).toEqual([[OUTPUTS, true], ["reader", true], ["probe", true]]);
    expect(goes([{ ...ram, connections: { q: "w" } }, stage("reader", "w", "z")])).toEqual([["ram", "reader", "w", true]]); // the code of the module can drive it
    const ring = blockDiagram(top([], [stage("u0", "c[0]", "c[1]"), stage("u1", "c[1]", "c[0]")]));
    expect(said(ring)).toEqual(["u0 u1 c[1]", "u1 u0 c[0]"]);
    expect(ring.links.map(({ from, open, back }) => [from, open, back]).sort()).toEqual([["top.u0", false, false], ["top.u1", false, true]]);
    expect(ring.selves).toEqual([]);
  });

  it("two instances of one name, in the branches of a generate, stand side by side with their own modules", () => {
    const twin = (module: string, branch: string, reads: string, inside: string[]) => ({ ...block("top.u_mul", [["a", "input"], ["y", "output"]], { a: reads, y: "p" }, inside.map((name) => block(`top.u_mul.${name}`, [], {}))), module, branch });
    const level = top([["a", "input"], ["b", "input"]], [twin("fast_mul", "if (FAST)", "a", ["core"]), twin("small_mul", "else of if (FAST)", "b", []), stage("next", "p", "")]);
    const diagram = blockDiagram(level), blocks = diagram.boxes.filter(({ node }) => node);
    expect(Object.fromEntries(blocks.map(({ id, node, inside }) => [id, [node!.module, node!.branch, inside]]))).toEqual({ "top.next": ["m_top.next", undefined, 0], "top.u_mul": ["fast_mul", "if (FAST)", 1], "top.u_mul#2": ["small_mul", "else of if (FAST)", 0] });
    expect(faults(diagram)).toEqual([]);
    expect(said(diagram)).toEqual([`${INPUTS} u_mul a`, `${INPUTS} u_mul#2 b`, "u_mul next p", "u_mul#2 next p"]);
    for (const { node, id } of blocks) expect(node!.path).toBe(id); // the way in leads to its own module
  });

  /** A block in a branch of the code, as the index gives it: "if (A)" is A yes, its else A no. */
  const under = (node: HierarchyNode, ...choices: string[]): HierarchyNode => ({ ...node, under: choices.map((one) => one.split(/ (?=\S*$)/) as [string, string]) });
  it("a macro or, instead of it, a model: the two are not tied to each other, and each has its own line to what reads it", () => {
    const macro = block("top.u_mem", [], { CLK: "clk", A: "a", Q: "q" }), model = block("top.u_mem", [["clk", "input"], ["a", "input"], ["q", "output"]], { clk: "clk", a: "a", q: "q" });
    const pins: Port[] = [["clk", "input"], ["a", "input"], ["y", "output"]], user = stage("user", "q", "y");
    for (const [first, second] of [[macro, model], [model, macro]]) {
      const diagram = blockDiagram(top(pins, [under(first, "SRAM yes"), under(second, "SRAM no"), user]));
      expect(said(diagram)).toEqual([`${INPUTS} u_mem clk,a`, `${INPUTS} u_mem#2 clk,a`, "u_mem user q", "u_mem#2 user q", `user ${OUTPUTS} y`]);
      expect(diagram.links.filter(({ open }) => open).map(({ from, to }) => [from, to])).toEqual([[first === macro ? "top.u_mem" : "top.u_mem#2", "top.user"]]); // nobody says which pin of the macro drives
      expect(faults(diagram)).toEqual([]);
      const ends = blockDiagram(top([["q", "output"]], [under(first, "SRAM yes"), under(second, "SRAM no")]));
      expect([said(ends), ends.links.some(({ open }) => open)]).toEqual([[`u_mem ${OUTPUTS} q`, `u_mem#2 ${OUTPUTS} q`], false]);
    }
    // Two macros: each is the first one in its own branch, and what stands beside both is tied to both. Nobody says which of the three drives the wire, so the probe shares it with its reader too.
    const probe = block("top.probe", [], { x: "q" });
    expect(said(blockDiagram(top([], [under(macro, "SRAM yes"), under(macro, "SRAM no"), probe, user])))).toEqual(["probe user q", "u_mem probe q", "u_mem user q", "u_mem#2 probe q", "u_mem#2 user q"]);
    // One that is always there comes first.
    expect(said(blockDiagram(top([], [probe, under(macro, "SRAM yes"), under(macro, "SRAM no"), user])))).toEqual(["probe u_mem q", "probe u_mem#2 q", "probe user q"]);
    // Built only sometimes: without it the next one is the first.
    expect(said(blockDiagram(top([], [under(macro, "SRAM yes"), probe, user])))).toEqual(["probe user q", "u_mem probe q", "u_mem user q"]);
    expect(said(blockDiagram(top([], [under(stage("pre", "", "q"), "SRAM yes"), under(macro, "SRAM no"), probe, user])))).toEqual(["pre probe q", "pre user q", "probe user q", "u_mem probe q", "u_mem user q"]);
  });

  it("a block whose pins nobody names has a line to what reads the wire, unless a driver is there whenever both are", () => {
    const macro = block("top.mem", [], { Q: "q" }), rom = stage("rom", "", "q"), user = stage("user", "q", "");
    const lines = (blocks: HierarchyNode[]) => blockDiagram(top([], blocks)).links.map(({ from, to, open }) => `${from.slice(4)} ${to.slice(4)}${open ? " open" : ""}`).sort();
    // Two conditions of which nobody says that one of them holds, a driver only for a test, and branches that each copy of a loop chooses.
    for (const [one, other] of [["D>512 yes", "D<=512 yes"], ["", "TEST yes"], ["#1 yes ", "#1 no "]])
      expect(lines([one ? under(macro, one!) : macro, under(rom, other!), user])).toEqual(["mem user open", "rom mem open", "rom user"]);
    expect(lines([macro, rom, user])).toEqual(["rom mem open", "rom user"]);
    expect(lines([under(macro, "W 1"), under(rom, "W 1"), user])).toEqual(["rom mem open", "rom user"]);
    expect(lines([macro, under(rom, "W 1"), under(user, "W 1")])).toEqual(["rom mem open", "rom user"]);
  });

  it("the drivers in the branches of one condition count together: one of them is there each time", () => {
    const macro = block("top.mem", [], { Q: "q" }), user = stage("user", "q", ""), cases = { "#7": ["8,16", "default"], "#8": ["0", "1", "default"] };
    /** Whether the macro has a line to the reader, with drivers under these conditions. */
    const tied = (drivers: string[][], here: string[] = []) => blockDiagram({ ...top([], [under(macro, ...here), ...drivers.map((choices, index) => under(stage(`rom${index}`, "", "q"), ...choices)), under(user, ...here)]), cases })
      .links.some(({ from, to }) => from === "top.mem" && to === "top.user");
    expect([["FAST yes"], ["FAST no"]].map((one) => tied([one]))).toEqual([true, true]);
    expect(tied([["FAST yes"], ["FAST no"]])).toBe(false);
    expect(tied([["FAST yes"], ["SLOW no"]])).toBe(true); // two conditions
    // else if: the last branch is missing, and there.
    expect([tied([["A yes"], ["A no", "B yes"]]), tied([["A yes"], ["A no", "B yes"], ["A no", "B no"]])]).toEqual([true, false]);
    expect(tied([["A yes", "B yes"], ["A no", "B yes"], ["B no"]])).toBe(false);
    // Each copy of a loop takes one of the two.
    expect([tied([["#5 yes "], ["#5 no "]]), tied([["#5 yes "], ["#6 no "]])]).toEqual([false, true]);
    // A case with a default, when each of its branches has a driver; of one without a default nobody knows that one is built.
    expect([tied([["#7 8,16"], ["#7 default"]]), tied([["#7 8,16 "], ["#7 default "]]), tied([["#8 0"], ["#8 default"]]), tied([["#9 0"], ["#9 1"]])]).toEqual([false, false, true, true]);
    // A condition can have the name of something that every object has.
    expect([tied([["constructor yes"]]), tied([["constructor yes"], ["constructor no"]]), tied([["toString yes "], ["toString no "]])]).toEqual([true, false, false]);
    // All of them in one branch: what is in the other one does not matter.
    expect([tied([["A yes", "B yes"], ["A yes", "B no"]], ["A yes"]), tied([["A yes", "B yes"], ["A yes", "B no"]]), tied([["#5 no "]], ["#5 yes "])]).toEqual([false, true, true]);
    // Many conditions do not take long, and then the line stays.
    const begin = performance.now();
    expect(tied(Array.from({ length: 30 }, (_, index) => [`K${index} yes`, `L${index} yes`, `W ${index}`]))).toBe(true);
    expect(performance.now() - begin).toBeLessThan(500);
  });

  it("two chains in the two branches of one condition stay two chains", () => {
    const chains = (names: string[]) => [under(stage(names[0], "a", "t"), "FAST yes"), under(stage(names[1], "t", "y"), "FAST yes"), under(stage(names[2], "a", "t"), "FAST no", "WIDE yes"), under(stage(names[3], "t", "y"), "FAST no", "WIDE yes"), under(stage(names[4], "{a, t}", "y"), "FAST no", "WIDE no")];
    const pins: Port[] = [["a", "input"], ["y", "output"]], ends = (names: string[]) => names.flatMap((name, index) => index % 2 ? [`${name} ${OUTPUTS} y`] : [`${INPUTS} ${name} a`]);
    expect(said(blockDiagram(top(pins, chains(["pf", "qf", "ps", "qs", "r"]))))).toEqual([...ends(["pf", "qf", "ps", "qs", "r"]), `r ${OUTPUTS} y`, "pf qf t", "ps qs t"].sort());
    expect(said(blockDiagram(top(pins, chains(["p", "q", "p", "q", "r"]))))).toEqual([...ends(["p", "q", "p#2", "q#2", "r"]), `r ${OUTPUTS} y`, "p q t", "p#2 q#2 t"].sort());
    // In a loop each copy can take another branch: the index then never says that the two exclude each other, and the line stays.
    const copies = blockDiagram(top([], [{ ...under(stage("low", "", "c[0]"), "#1 yes "), branch: "if (i==0)" }, { ...under(stage("high", "c[i-1]", "c[i]"), "#1 no "), branch: "else of if (i==0)" }]));
    expect(said(copies)).toEqual(["low high c"]);
  });

  it("a wire to seven blocks of which one is built goes to one", () => {
    const sizes = Array.from({ length: 7 }, (_, index) => under(stage("mem", "a", "q"), `W ${2 ** index}`));
    const diagram = blockDiagram(top([["a", "input"]], [...sizes, stage("user", "q", "")]));
    expect([diagram.everywhere, diagram.links.length]).toEqual([[], 14]);
    const crowd = Array.from({ length: 6 }, (_, index) => under(stage(`u${index}`, "a", ""), "W 1"));
    expect(blockDiagram(top([["a", "input"]], [...sizes, ...crowd])).everywhere).toEqual([{ net: "a", blocks: 13 }]);
    expect(blockDiagram(top([["a", "input"]], [...crowd.slice(0, 4), under(stage("v", "a", ""), "X yes"), under(stage("w", "a", ""), "X no")])).everywhere).toEqual([]);
    // A second condition that both parts have counts too: of these six never more than five are built.
    const shared = (more: string[]) => blockDiagram(top([["a", "input"]], [...Array.from({ length: 4 }, (_, index) => stage(`u${index}`, "a", "")), under(stage("v", "a", ""), "K yes", "L yes"), under(stage("w", "a", ""), ...more)]));
    expect([shared(["L no"]).everywhere, shared(["L no"]).links.length]).toEqual([[], 6]);
    expect(shared(["L yes"]).everywhere).toEqual([{ net: "a", blocks: 6 }]);
    // Many conditions of their own do not take long.
    const each = Array.from({ length: 60 }, (_, index) => under(stage(`u${index}`, "a", ""), `K${index >> 1} ${index % 2}`, `L ${index}`)), begin = performance.now();
    expect(blockDiagram(top([["a", "input"]], each)).everywhere).toEqual([]);
    blockDiagram(top([["a", "input"]], each.map((one, index) => ({ ...one, under: Array.from({ length: 20 }, (_, key): [string, string] => [`K${key}`, String((index * 7 + key * 3) % 5)]) }))));
    expect(performance.now() - begin).toBeLessThan(500);
  });

  it("names a wire that goes to many blocks and does not draw it", () => {
    const diagram = blockDiagram(top([["clk", "input"]], Array.from({ length: 8 }, (_, index) => stage(`s${index}`, `{clk, w${index}}`, `w${index + 1}`))));
    expect(diagram.everywhere).toEqual([{ net: "clk", blocks: 8 }]);
    expect(diagram.links).toHaveLength(7);
  });

  it("30 blocks: none over another, no wire under a block, and all inside the sheet", () => {
    const wide = Array.from({ length: 30 }, (_, index) => stage(`u${index}`, `{w${(index * 7) % 30}, w${Math.floor(index / 3)}, in}`, `w${index + 1}`));
    for (const [gap, alone] of [[84, 1], [180, 1], [84, 0]] as const) {
      const diagram = blockDiagram(top([["in", "input"], ["w30", "output"]], [...wide, block("top.alone", [], {})].slice(0, 30 + alone)), gap);
      expect(diagram.boxes).toHaveLength(31 + alone); // the outputs too; "in" goes to too many blocks
      expect(diagram.links.length).toBeGreaterThan(25);
      expect(faults(diagram)).toEqual([]);
      for (const box of diagram.boxes) expect([box.x >= 0, box.y >= 0, box.x + WIDTH <= diagram.width, box.y + box.h <= diagram.height]).toEqual([true, true, true, true]);
      for (const { path } of diagram.links) for (const point of path) expect(point.y >= 0 && point.y <= diagram.height).toBe(true);
    }
  });

  it("500 blocks: the largest ones, at once", () => {
    const many = Array.from({ length: 500 }, (_, index) => ({ ...stage(`u${index}`, `{w${index}, w${(index * 13) % 500}, w${(index * 29) % 500}}`, `w${index + 1}`), children: index % 10 === 3 ? Array.from({ length: index }, (__, child) => block(`top.u${index}.c${child}`, [], {})) : [] }));
    const before = performance.now(), diagram = blockDiagram(top([], many)), took = performance.now() - before;
    expect(diagram.blocks).toBe(500);
    expect(diagram.boxes).toHaveLength(MOST_BLOCKS);
    expect(Math.min(...diagram.boxes.map(({ inside }) => inside))).toBe(103); // 40 of the 50 blocks with something inside
    expect(took).toBeLessThan(500);
    const chain = Array.from({ length: 2000 }, (_, index) => stage(`u${index}`, `c[${index}]`, `{c[${index + 1}], d[${index % 64}]}`)), begin = performance.now();
    expect(blockDiagram(top([["d", "output"]], chain)).links.length).toBeGreaterThan(30);
    expect(performance.now() - begin).toBeLessThan(500);
    // The worst sheet: every block is tied to every other one.
    const each = Array.from({ length: 200 }, (_, index) => block(`top.t${index}`, Array.from({ length: 200 }, (__, port): Port => [`p${port}`, port === index ? "output" : "input"]), Object.fromEntries(Array.from({ length: 200 }, (__, port) => [`p${port}`, `n${Math.min(port, index)}_${Math.max(port, index)}`]))));
    const start = performance.now(); blockDiagram(top([], each));
    expect(performance.now() - start).toBeLessThan(1500);
  });
});

describe("what is said on and about a block", () => {
  it.each([
    ["in full, where there is room", ["if (FAST)", "else of if (FAST)"], ["if (FAST)", "else of if (FAST)"]],
    ["the front", ["if (LONG_NAME_ENABLED)", "else of if (LONG_NAME_ENABLED)"], ["if (LONG_NAME_ENABLE…", "else of if (LONG_NAM…"]],
    ["the end of a case", ["case (WIDTH_OF_DATA) 8", "case (WIDTH_OF_DATA) 16", "case (WIDTH_OF_DATA) 32"], ["…se (WIDTH_OF_DATA) 8", "…e (WIDTH_OF_DATA) 16", "…e (WIDTH_OF_DATA) 32"]],
    ["the end behind a kind", ["library cell, if (LONG_NAME), if (X)", "library cell, if (LONG_NAME), else of if (X)"], ["… (LONG_NAME), if (X)", "…AME), else of if (X)"]],
    ["both ends", ["if (LONG_NAME_ENABLED), if (X)", "if (LONG_NAME_ENABLED), else of if (X)", "else of if (LONG_NAME_ENABLED), if (X)", "else of if (LONG_NAME_ENABLED), else of if (X)"], ["if (LONG_N…D), if (X)", "if (LONG_N… of if (X)", "else of if…D), if (X)", "else of if… of if (X)"]],
    ["a number, when no cut helps", [...["ONE", "TWO"].map((name) => `if (${"A".repeat(20)}_${name}_${"B".repeat(20)})`), "if (C)"], ["1 of 3", "2 of 3", "if (C)"]],
    ["the front of one that has no twin", ["case (WIDTH_OF_DATA) 8"], ["case (WIDTH_OF_DATA)…"]],
  ])("the words on blocks of one name are cut so that they differ: %s", (_, marks, cut) => {
    expect(shortMarks(marks, 21)).toEqual(cut);
  });
  it("a block of the project that is built on its own is no finished one without sources", () => {
    const macro = { ...block("top.u_a", [], {}), kind: "macro" as const };
    expect(unseen(macro, ["blocks/count4.v"])).toBe("This block is built on its own. Its code is in blocks/count4.v.");
    expect(unseen(macro, ["a.v", "b.v", "c.v"])).toBe("This block is built on its own. Its code is in a.v, b.v and c.v.");
    expect(unseen(macro)).toBe("This is a finished block. Its inside is not in your sources.");
  });
});

describe("two instances with one path", () => {
  const twins = top([], [block("top.u", [], {}, [block("top.u.a", [], {})]), block("top.v", [], {}), { ...block("top.u", [], {}, [block("top.u.a", [], {}), block("top.u.a", [], {})]), branch: "if (B)", instantiatedAt: 20 }, { ...block("top.u", [], {}), branch: "if (B)" }]);
  const paths = (node: HierarchyNode): string[] => [node.path, ...node.children.flatMap(paths)];
  it("get a path of their own, with all that is inside, and words that tell them apart", () => {
    const own = apart(twins);
    expect(paths(own)).toEqual(["top", "top.u", "top.u.a", "top.v", "top.u#2", "top.u#2.a", "top.u#2.a#2", "top.u#3"]);
    expect(paths(own).map(written)).toEqual(paths(twins));
    expect(own.children.map(({ branch }) => branch)).toEqual(["line 1", undefined, "if (B), line 20", "if (B), line 1"]);
    expect(paths(apart(own))).toEqual(paths(own));
  });
  it("and a design without them stays as it is", () => {
    const plain = top([], [block("top.u", [], {}, [block("top.u.a", [], {})]), { ...block("top.v", [], {}), branch: "if (B)" }]);
    expect(apart(plain)).toEqual(plain);
  });
});
