// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { DesignHierarchy, HierarchyNode, ProjectInfo } from "../types";
import { click, mount, press } from "../ui/testing";
import { DesignHierarchyPanel } from "./DesignHierarchyPanel";

vi.mock("../api/client", () => ({ api: { designHierarchy: vi.fn() } }));
const block = (path: string, ports: [string, string][], connections: Record<string, string>, children: HierarchyNode[] = []): HierarchyNode => ({ instance: path.split(".").at(-1)!, module: `${path.split(".").at(-1)}_mod`, path, kind: "module",
  file: "rtl/cpu.sv", line: 3, connections, params: {}, generated: false, instantiatedAt: 9, children, ports: ports.map(([name, direction]) => ({ name, direction, range: "" })) });
const adder = block("cpu.alu.add", [["a", "input"], ["sum", "output"]], { a: "left", sum: "result" });
const alu = block("cpu.alu", [["left", "input"], ["result", "output"]], { left: "operand", result: "answer" }, [adder]);
const cpu = block("cpu", [["go", "input"], ["answer", "output"]], {}, [alu, block("cpu.regs", [["en", "input"], ["q", "output"]], { en: "go", q: "operand[7:0]" })]);
const project = { root: "/p", descriptorPath: "/p/cpu.nanomuck", descriptor: { name: "CPU", design: { top: "cpu", sources: [], testbenches: [] } } } as unknown as ProjectInfo;
async function open(tree = cpu, initialPath?: string, shown = project) {
  vi.mocked(api.designHierarchy).mockResolvedValue({ top: tree.module, view: "synthesis", tree, modules: 3, instances: 4, unused: [], issues: [], warnings: [] } as DesignHierarchy);
  const onOpenSource = vi.fn();
  await mount(<DesignHierarchyPanel project={shown} initialPath={initialPath} onOpenSource={onOpenSource} onClose={vi.fn()} />);
  await act(async () => { await Promise.resolve(); });
  return onOpenSource;
}
const button = (words: string) => [...document.querySelectorAll("button")].find((item) => item.textContent!.trim() === words)!;
const blocks = () => [...document.querySelectorAll<SVGGElement>(".block")];
const named = (name: string) => blocks().find((item) => item.getAttribute("aria-label")!.startsWith(`${name},`))!;
const sheet = () => document.querySelector<SVGSVGElement>(".blocks-sheet svg")!;

it("draws the blocks of the top, tells what each is tied to, and shows the chosen one below", async () => {
  await open(); await click(button("Block diagram"));
  expect(document.querySelector(".hier-tree")).toBeNull();
  expect(sheet().getAttribute("aria-label")).toBe("Blocks in cpu");
  expect(blocks().map((item) => item.getAttribute("aria-label")).sort()).toEqual(["alu, module alu_mod; 1 block inside; gets wires from regs; gives wires to the outputs", "regs, module regs_mod; no blocks inside; gets wires from the inputs; gives wires to alu"]);
  expect(document.querySelectorAll(".block-wire")).toHaveLength(3);
  await click(named("regs"));
  expect(document.querySelector(".hier-detail h3")!.textContent).toBe("regs regs_mod");
  expect(document.querySelectorAll(".block-wire.selected")).toHaveLength(2);
});

it("Enter goes into a block and Backspace back; the keys stay with the sheet", async () => {
  await open(); await click(button("Block diagram"));
  await act(async () => named("regs").focus()); await press(named("regs"), "Enter");
  expect(document.querySelector(".blocks-said")!.textContent).toBe("regs has no blocks inside.");
  await act(async () => named("alu").focus()); await press(named("alu"), "Enter");
  expect(sheet().getAttribute("aria-label")).toBe("Blocks in alu");
  expect(blocks()).toHaveLength(1);
  expect(document.activeElement).toBe(sheet());
  expect(document.querySelector(".blocks-bar nav")!.textContent).toBe("cpu › alu");
  await press(sheet(), "Backspace");
  expect(sheet().getAttribute("aria-label")).toBe("Blocks in cpu");
  expect(document.activeElement).toBe(sheet());
});

it("a double click goes in, the way back is a button too, and the tree shows the same block", async () => {
  await open(); await click(button("Block diagram"));
  await act(async () => { named("alu").dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
  await click(named("add")); await click(button("Tree"));
  expect(document.querySelector(".hier-row.selected")!.textContent).toContain("add");
  await click(button("Block diagram"));
  expect(sheet().getAttribute("aria-label")).toBe("Blocks in alu"); // where the chosen block stands
  await click(button("Back to cpu"));
  expect(sheet().getAttribute("aria-label")).toBe("Blocks in cpu");
});

it("opens where the chosen block stands, else where the drawing begins", async () => {
  const many = Array.from({ length: 24 }, (_, index) => block(`cpu.u${index}`, [["a", "input"], ["b", "input"], ["y", "output"]], { a: `w${index}`, b: `w${(index * 7) % 24}`, y: `w${index + 1}` }));
  await open(block("cpu", [], {}, many)); await click(button("Block diagram"));
  const place = (item: Element) => { const box = item.querySelector("rect")!; return [Number(box.getAttribute("x")), Number(box.getAttribute("y")) + Number(box.getAttribute("height")) / 2]; };
  const [, begins] = place(blocks()[0]!);
  expect(begins).toBeGreaterThan(60);
  expect(document.querySelector(".blocks-sheet")!.scrollTop).toBeCloseTo(begins!, 0);
  await click(button("Tree")); await click([...document.querySelectorAll(".hier-name")].find((item) => item.textContent!.includes("u9"))!); await click(button("Block diagram"));
  expect(document.querySelector(".blocks-sheet")!.scrollLeft).toBeCloseTo(place(named("u9"))[0]! + 88, 0);
});

it("shows the names of the wires when they are asked for", async () => {
  await open(); await click(button("Block diagram"));
  const names = () => [...document.querySelectorAll(".block-wire text")].map((item) => item.textContent).sort();
  expect(names()).toEqual([]);
  await click(document.querySelector(".blocks-bar input")!);
  expect(names()).toEqual(["answer", "go", "operand"]);
});

it("says how many blocks are left out, and which wires", async () => {
  await open(block("cpu", [["clk", "input"]], {}, Array.from({ length: 500 }, (_, index) => block(`cpu.u${index}`, [["clk", "input"]], { clk: "clk" }))));
  await click(button("Block diagram"));
  expect(blocks()).toHaveLength(40);
  expect(document.querySelector(".blocks-left")!.textContent).toBe("cpu has 500 blocks. These are the 40 largest; Tree lists all of them.");
  expect(document.querySelector(".blocks-notes")!.textContent).toContain("Not drawn, because they go to many blocks: clk (500).");
});

it("a design without blocks says so", async () => {
  await open(block("cpu", [], {})); await click(button("Block diagram"));
  expect(document.querySelector(".blocks-sheet")!.textContent).toBe("cpu has no blocks inside.");
});

/** What the index gives for "if (FAST) fast_mul u_mul(...); else small_mul u_mul(...);": two instances with one path. */
const twins = block("cpu", [["a", "input"], ["y", "output"]], {}, [
  { ...block("cpu.u_mul", [["a", "input"], ["y", "output"]], { a: "a", y: "p" }, [block("cpu.u_mul.core", [], {})]), module: "fast_mul", branch: "if (FAST)", instantiatedAt: 5 },
  { ...block("cpu.u_mul", [["a", "input"], ["y", "output"]], { a: "a", y: "p" }), module: "small_mul", branch: "else of if (FAST)", instantiatedAt: 6 },
  block("cpu.out", [["d", "input"], ["q", "output"]], { d: "p", q: "y" })]);

it("two instances of one name are two blocks, each with its branch, its module and its own way in", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  await open(twins); await click(button("Block diagram"));
  expect(blocks().map((item) => item.getAttribute("aria-label"))).toEqual(expect.arrayContaining([
    "u_mul, module fast_mul, if (FAST); 1 block inside; gets wires from the inputs; gives wires to out", "u_mul, module small_mul, else of if (FAST); no blocks inside; gets wires from the inputs; gives wires to out",
    "out, module out_mod; no blocks inside; gets wires from u_mul [if (FAST)], u_mul [else of if (FAST)]; gives wires to the outputs"]));
  const [fast, small] = ["fast_mul", "small_mul"].map((name) => blocks().find((item) => item.getAttribute("aria-label")!.includes(name))!);
  expect([...small.querySelectorAll("text")].map((item) => item.textContent)).toEqual(["u_mul", "small_mul", "else of if (FAST)"]);
  expect(fast.querySelector("rect")!.getAttribute("y")).not.toBe(small.querySelector("rect")!.getAttribute("y"));
  expect(document.querySelector(".blocks-notes")!.textContent).toContain("Some blocks are built only under a condition, for example if (FAST). NanoMuck does not work out which ones are built, so it shows all of them.");
  await click(small);
  expect(document.querySelectorAll(".block.selected")).toHaveLength(1);
  expect(document.querySelector(".hier-detail")!.textContent).toMatch(/^u_mul small_mulcpu\.u_mulmodule · else of if \(FAST\)/);
  await press(small, "Enter");
  expect(document.querySelector(".blocks-said")!.textContent).toBe("u_mul has no blocks inside.");
  await press(fast, "Enter");
  expect(blocks().map((item) => item.getAttribute("aria-label"))).toEqual(["core, module core_mod; no blocks inside"]);
  await click(button("Tree"));
  const rows = () => [...document.querySelectorAll(".hier-row")];
  expect(rows().map((item) => [item.textContent, item.classList.contains("selected")])).toEqual([["▾cpu cpu_mod3", false], ["▾u_mul fast_mulif (FAST)1", true], ["·core core_mod", false], ["·u_mul small_mulelse of if (FAST)", false], ["·out out_mod", false]]);
  for (const [row, module] of [[1, "fast_mul"], [3, "small_mul"]] as const) {
    await click(rows()[row]!.querySelector(".hier-name")!);
    expect(document.querySelector(".hier-detail h3")!.textContent).toBe(`u_mul ${module}`);
    expect(document.querySelectorAll(".hier-row.selected")).toHaveLength(1);
  }
  await click(button("Expand all"));
  expect(rows()).toHaveLength(5);
  expect(error).not.toHaveBeenCalled(); // React names two children with one key
});

it.each([
  ["missing", "gone, module gone_mod, missing", "gone: No source defines this module, so NanoMuck does not know what is inside. Add its file to the design sources."],
  ["macro", "gone, module gone_mod, hard macro", "gone: This is a finished block. Its inside is not in your sources."],
  ["cell", "gone, module gone_mod, library cell", "gone: This is a finished block. Its inside is not in your sources."],
  ["recursive", "gone, module gone_mod, recursive", "gone: This module contains itself. Its blocks are drawn once, where it stands first."],
  ["interface", "gone, module gone_mod, interface", "gone: NanoMuck lists only the blocks of modules, not what is inside this one."],
] as const)("does not say of a block of the kind %s that it has nothing inside", async (kind, label, said) => {
  await open(block("cpu", [], {}, [{ ...block("cpu.gone", [], {}), kind }])); await click(button("Block diagram"));
  expect(named("gone").getAttribute("aria-label")).toBe(label);
  await press(named("gone"), "Enter");
  expect(document.querySelector(".blocks-said")!.textContent).toBe(said);
});

it("a block that is built on its own says so and leads to its code; its outputs go out", async () => {
  // The shape of examples/chip-blocks: the index gives no ports for such a block.
  const own = (name: string, bit: number, out: string, more: Partial<HierarchyNode> = {}) => ({ ...more, ...block(`cpu.${name}`, [], { clk: "clk", enable: `enable[${bit}]`, count: out }), module: "count4", kind: "macro" as const, file: undefined, line: undefined });
  const built = { ...project, descriptor: { ...project.descriptor, blocks: { count4: { sources: ["blocks/count4.v", "blocks/carry.v"], clock: { port: "clk", periodNs: 10 }, dieArea: [0, 0, 60, 60] } } } } as unknown as ProjectInfo;
  const onOpenSource = await open(block("cpu", [["clk", "input"], ["enable", "input"], ["a", "output"], ["b", "output"]], {}, [own("u_a", 0, "a", { placement: { location: [30, 50], orientation: "FN" } }), own("u_b", 1, "b")]), undefined, built);
  expect([...document.querySelectorAll(".hier-row")].map((item) => Boolean(item.querySelector(".hier-placed")))).toEqual([false, true, false]);
  await click(button("Block diagram")); await press(named("u_a"), "Enter");
  const said = "This block is built on its own. Its code is in blocks/count4.v and blocks/carry.v.";
  expect(document.querySelector(".blocks-said")!.textContent).toBe(`u_a: ${said} The buttons below open it.`);
  expect(document.querySelectorAll(".block-wire path[marker-end]")).toHaveLength(4);
  expect(document.querySelector(".blocks-notes")!.textContent).not.toContain("has no arrow");
  await click(named("u_a"));
  expect(document.querySelector(".hier-detail")!.textContent).toContain(`${said} Placed at (30, 50) µm, orientation FN.`);
  await click(button("Open its code (blocks/count4.v)"));
  expect(onOpenSource).toHaveBeenCalledWith("blocks/count4.v", 1);
  await click(named("u_b")); // without a place of its own nothing is claimed about it
  expect(document.querySelector(".blocks-said")!.textContent).toBe(""); // the buttons below are those of the other one now
  expect(document.querySelector(".hier-detail")!.textContent).toContain(said);
  expect(document.querySelector(".hier-detail")!.textContent).not.toMatch(/[Pp]laced|SRAM/);
});

it("a macro or, instead of it, a model: no line between them, and twins with a long condition can be told apart", async () => {
  const pins: [string, string][] = [["a", "input"], ["q", "output"]], condition = "if (USE_THE_LARGE_MEMORY)", more = `else of ${condition}`;
  const small = (path: string, branch: string, under: [string, string][]) => ({ ...block(path, pins, { a: "a", q: "q" }), module: "reg_mem", branch, under });
  await open(block("cpu", [["a", "input"]], {}, [{ ...block("cpu.u_mem", [], { A: "a", Q: "q" }), kind: "cell", branch: condition, under: [["L", "yes"]] },
    small("cpu.u_mem", `${more}, if (W==8)`, [["L", "no"], ["W==8", "yes"]]), small("cpu.u_mem", `${more}, else of if (W==8)`, [["L", "no"], ["W==8", "no"]]), block("cpu.user", [["d", "input"]], { d: "q" })]));
  await click(button("Block diagram"));
  expect(document.querySelectorAll(".block-wire")).toHaveLength(6);
  expect(blocks().map((item) => item.getAttribute("aria-label"))).toEqual(expect.arrayContaining([
    `u_mem, module u_mem_mod, library cell, ${condition}; gets wires from the inputs; shares wires with user`,
    `u_mem, module reg_mem, ${more}, if (W==8); no blocks inside; gets wires from the inputs; gives wires to user`]));
  expect(named("user").getAttribute("aria-label")).toContain(`shares wires with u_mem [${condition}]`);
  const marks = blocks().flatMap((item) => item.querySelector(".block-mark")?.textContent ?? []);
  expect([marks.length, new Set(marks).size]).toEqual([3, 3]);
  expect(document.querySelector(".blocks-notes")!.textContent).not.toContain("only when both are built");
  await click(button("Tree"));
  const rows = [...document.querySelectorAll(".hier-row")].flatMap((row) => [...row.querySelectorAll("em")].filter((item) => item.title).map((item) => [item.textContent!, item.title]));
  expect(rows.map(([, title]) => title)).toEqual([condition, `${more}, if (W==8)`, `${more}, else of if (W==8)`]);
  expect([new Set(rows.map(([words]) => words)).size, Math.max(...rows.map(([words]) => words.length))]).toEqual([3, 40]);
});

it("a line between blocks of different conditions says when it is there", async () => {
  const at = (name: string, i: string, o: string, branch: string) => ({ ...block(`cpu.${name}`, [["i", "input"], ["o", "output"]], { i, o }), branch });
  await open(block("cpu", [], {}, [at("a", "", "p", "if (W>8)"), at("b", "p", "", "if (W<9)")])); await click(button("Block diagram"));
  expect(document.querySelector(".blocks-notes")!.textContent).toContain("so it shows all of them. A line between two such blocks is there only when both are built.");
});

it("the blocks of a chain over one bus are tied one to the next, and what is not drawn is said", async () => {
  const fa = (index: number | string, next: number | string) => block(`cpu.fa${index}`, [["cin", "input"], ["cout", "output"]], { cin: `c[${index}]`, cout: `c[${next}]` });
  await open(block("cpu", [], {}, Array.from({ length: 8 }, (_, index) => fa(index, index + 1)))); await click(button("Block diagram"));
  expect(document.querySelectorAll(".block-wire")).toHaveLength(7);
  expect(named("fa3").getAttribute("aria-label")).toContain("gets wires from fa2; gives wires to fa4");
  expect(document.querySelector(".blocks-notes")!.textContent).not.toMatch(/Not drawn|has no arrow|brackets/);
  await click(document.querySelector(".blocks-bar input")!);
  expect([...document.querySelectorAll(".block-wire text")].map((item) => item.textContent).sort()).toEqual([1, 2, 3, 4, 5, 6, 7].map((bit) => `c[${bit}]`));
});

it("says of a wire that a block drives and reads itself, and of a line whose direction nobody knows", async () => {
  await open(block("cpu", [], {}, [block("cpu.a", [["i", "input"], ["o", "output"]], { i: "c[N]", o: "c[N+1]" }), block("cpu.b", [["i", "input"], ["o", "output"]], { i: "c[N+1]", o: "c[N+2]" })]));
  await click(button("Block diagram"));
  expect(document.querySelector(".block-wire title")!.textContent).toBe("a – b: c");
  expect(document.querySelector(".blocks-notes")!.textContent).toContain("Where a line has no arrow, NanoMuck does not know in which direction the signal goes.");
  expect(document.querySelector(".blocks-notes")!.textContent).toContain("Not drawn, because one block drives and reads the same wire: a (c), b (c). In a generate loop such a wire can go from one copy to the next.");
  expect(document.querySelector(".blocks-notes")!.textContent).toContain("The code has a name or a calculation in the brackets, such as [i] or [i+1], behind c. NanoMuck does not work out which bits that is, so it can draw a line too many there.");
  expect(named("a").getAttribute("aria-label")).toBe("a, module a_mod; no blocks inside; shares wires with b");
});
