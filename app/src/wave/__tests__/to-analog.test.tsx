// @vitest-environment jsdom
/** A signal of a digital wave goes into an analog circuit from the menu of its row and from the signal browser. */
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signalOfRow } from "../ui/toAnalog";
import { makeVcdRaw } from "./digital-support";
import { click, mountDocument, type Mounted } from "./doc-support";
import { mountTree, mustModel, parseText } from "./tree-support";

const VCD = makeVcdRaw(["$var wire 1 ! clk $end", "$var wire 4 # count [3:0] $end"], [[0, ["0!", "b0000 #"]], [5, ["1!", "b0001 #"]], [10, ["0!", "b0010 #"]]]);
const NAME = "Use in an analog circuit…";
let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; });
const open = (target: Element) => act(async () => { target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 })); });
const entry = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent!.includes(NAME));

describe("a digital signal for an analog circuit", () => {
  it("the menu of a row names the signal and its wires", async () => {
    const use = vi.fn();
    mounted = await mountDocument({ source: VCD, onUseInAnalog: use });
    await open(mounted.host.querySelector('.wave-row[data-row^="top.count"]')!);
    await click(entry(mounted.host)!);
    expect(use).toHaveBeenCalledExactlyOnceWith({ path: "top.count", width: 4 });
  });
  it("a file without a run has no such entry", async () => {
    mounted = await mountDocument({ source: VCD });
    await open(mounted.host.querySelector('.wave-row[data-row="top.clk"]')!);
    expect(mounted.host.querySelector(".wave-row-menu")).not.toBeNull();
    expect(entry(mounted.host)).toBeUndefined();
  });
  it("the signal browser has it too, and closes its menu", async () => {
    const use = vi.fn(), model = mustModel(parseText(VCD));
    const tree = await mountTree({ header: model.header, activity: null, initialHideConstants: false, height: 280, onUseInAnalog: use });
    try {
      await open([...tree.host.querySelectorAll('[role="treeitem"]')].find(node => node.textContent!.includes("clk"))!);
      await click(entry(tree.host)!);
      expect(use).toHaveBeenCalledExactlyOnceWith({ path: "top.clk", width: 1 });
      expect(tree.host.querySelector(".wave-tree-menu")).toBeNull();
    } finally { await tree.unmount(); }
  });
  it("one wire of a bundle keeps its number", () => {
    expect(signalOfRow({ path: "top.count", label: "count [3]", width: 1 })).toEqual({ path: "top.count[3]", width: 1 });
    expect(signalOfRow({ path: "top.m[3]", label: "m[3]", width: 1 })).toEqual({ path: "top.m[3]", width: 1 });
    expect(signalOfRow({ path: "top.count", label: "count [7:0]", width: 8 })).toEqual({ path: "top.count", width: 8 });
  });
});
