// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { click, mountDocument, press, texts, pointer, type Mounted } from "./doc-support";
import { makeVcd, names } from "./tree-support";

let mounted: Mounted | null = null;
beforeEach(() => { try { window.localStorage.removeItem("nanomuck.wave.hideConstants"); } catch { /* none */ } });
afterEach(async () => { await mounted?.unmount(); mounted = null; document.body.replaceChildren(); });

const rowNames = (host: HTMLElement) => texts(host, '.wave-names [role="option"] .wave-row-name');
const treeItem = (host: HTMLElement, label: string) => [...host.querySelectorAll<HTMLElement>('[role="treeitem"][data-decl]')].find((el) => el.querySelector(".wave-tree-name")!.textContent === label)!;
const dbl = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })); });
const message = (host: HTMLElement) => host.querySelector(".wave-message")!.textContent;

const SMALL = makeVcd({
  scopes: [{ name: "top", signals: ["clk", "rst", "a"], children: [{ name: "sub", signals: ["x", "y", "z", "q [5]", "q [6]", "clk2"] }] }],
  aliases: { "top.sub.clk2": "top.clk" }, steps: 4,
});

describe("W3b2-A3 adding signals (SIG-03)", () => {
  it("W3b2-A3 double-click, Enter and drag add one row each; the same path says Already shown", async () => {
    mounted = await mountDocument({ source: SMALL });
    const host = mounted.host;
    expect(rowNames(host)).toEqual(["clk", "rst", "a"]);
    await press(host.querySelector('[role="slider"]')!, "a");
    await dbl(treeItem(host, "x"));
    expect(rowNames(host)).toEqual(["clk", "rst", "a", "x"]);
    expect(host.querySelector('[role="option"][aria-selected="true"] .wave-row-name')!.textContent).toBe("x");
    // Enter adds the active row; a row that is shown is selected again and the status says so.
    const y = treeItem(host, "y");
    await click(y);
    await press(y, "Enter");
    expect(rowNames(host)).toEqual(["clk", "rst", "a", "x", "y"]);
    await click(treeItem(host, "x"));
    await press(treeItem(host, "x"), "Enter");
    expect(rowNames(host)).toEqual(["clk", "rst", "a", "x", "y"]);
    expect(message(host)).toBe("Already shown");
    // Drag from the tree onto the row list.
    const data = new Map<string, string>();
    const transfer = { setData: (k: string, v: string) => { data.set(k, v); }, getData: (k: string) => data.get(k) ?? "", types: ["application/x-nanomuck-wave-signals"], effectAllowed: "", dropEffect: "" };
    const fire = (el: Element, type: string) => act(async () => { const event = new Event(type, { bubbles: true, cancelable: true }); Object.defineProperty(event, "dataTransfer", { value: transfer }); el.dispatchEvent(event); });
    await fire(treeItem(host, "z"), "dragstart");
    await fire(host.querySelector(".wave-names")!, "dragover");
    await fire(host.querySelector(".wave-names")!, "drop");
    // The new row goes after the selected row, which is x after the Already shown step.
    expect(rowNames(host)).toEqual(["clk", "rst", "a", "x", "z", "y"]);
  });

  it("W3b2-A3 an alias path becomes its own row and its tooltip names the other one; per-bit scalars q [5] and q [6] stay distinct", async () => {
    const onProbe = vi.fn();
    mounted = await mountDocument({ source: SMALL, onProbe });
    const host = mounted.host;
    await press(host.querySelector('[role="slider"]')!, "a");
    await dbl(treeItem(host, "clk2"));
    expect(rowNames(host)).toEqual(["clk", "rst", "a", "clk2"]);
    // The name has the whole width of the column: what the row shares stands in its tooltip.
    expect(texts(host, ".wave-names .wave-row-note")).toEqual([]);
    const tips = [...host.querySelectorAll<HTMLElement>('.wave-names [role="option"]')].map((el) => el.title);
    expect(tips).toEqual(["top.clk", "top.rst", "top.a", "top.sub.clk2\nsame signal as top.clk"]);
    await dbl(treeItem(host, "q [5]"));
    await dbl(treeItem(host, "q [6]"));
    expect(rowNames(host)).toEqual(["clk", "rst", "a", "clk2", "q [5]", "q [6]"]);
    expect([...host.querySelectorAll<HTMLElement>('.wave-names [role="option"]')].map((el) => el.dataset.row).slice(-2)).toEqual(["top.sub.q [5]", "top.sub.q [6]"]);
    // onProbe receives the path without the range.
    await click(host.querySelector('.wave-names [data-row="top.sub.q [5]"]')!);
    expect(onProbe).toHaveBeenCalledWith("top.sub.q");
  });

  it("W3b2-A3 Add scope stops at 200 with the status text; Add recursively stops at 500", async () => {
    mounted = await mountDocument({ source: makeVcd({ scopes: [{ name: "big", signals: names("s", 2400) }], steps: 2 }) });
    const host = mounted.host;
    expect(mounted.store.getState().edits.present.rows.length).toBe(24);
    await press(host.querySelector('[role="slider"]')!, "a");
    await click(host.querySelector("[data-scope]")!);
    await click(host.querySelector('[data-action="add-scope"]')!);
    expect(mounted.store.getState().edits.present.rows.length).toBe(24 + 200);
    expect(message(host)).toBe("Added 200 of 2,400. At most 200 at once: choose a smaller scope, or add again.");
    await mounted.unmount();
    const children = [0, 1, 2].map((k) => ({ name: `c${k}`, signals: names("t", 200) }));
    mounted = await mountDocument({ source: makeVcd({ scopes: [{ name: "deep", children }], steps: 2 }) });
    const deep = mounted.host;
    await press(deep.querySelector('[role="slider"]')!, "a");
    await click(deep.querySelector("[data-scope]")!);
    await click(deep.querySelector('[data-action="add-recursively"]')!);
    expect(mounted.store.getState().edits.present.rows.length).toBe(24 + 500);
    expect(message(deep)).toBe("Added 500 of 600. At most 500 at once: choose a smaller scope, or add again.");
    // Again adds the rest (24 rows were there from the start), and then nothing is left to say.
    await click(deep.querySelector('[data-action="add-recursively"]')!);
    expect(mounted.store.getState().edits.present.rows.length).toBe(600);
    expect(message(deep)).toBe("Added 76 signals");
    await click(deep.querySelector('[data-action="add-recursively"]')!);
    expect(message(deep)).toBe("Nothing to add");
  });

  it("W3b2-A3 rows reorder with Alt+Down and by dragging a row", async () => {
    mounted = await mountDocument({ source: SMALL });
    const host = mounted.host;
    const first = host.querySelector<HTMLElement>('.wave-names [data-row="top.clk"]')!;
    await click(first);
    await press(first, "ArrowDown", { altKey: true });
    expect(rowNames(host)).toEqual(["rst", "clk", "a"]);
    // Drag `rst` below `a`: pointer down on the row, move past the third row, release.
    const rst = host.querySelector<HTMLElement>('.wave-names [data-row="top.rst"]')!;
    const list = host.querySelector<HTMLElement>(".wave-rows-body")!;
    await pointer(rst, "pointerdown", { clientY: 10 });
    await pointer(list, "pointermove", { clientY: 3 * 32 + 4 });
    await pointer(list, "pointerup", { clientY: 3 * 32 + 4 });
    expect(rowNames(host)).toEqual(["clk", "a", "rst"]);
    await press(host.querySelector('[role="slider"]')!, "z", { ctrlKey: true });
    expect(rowNames(host)).toEqual(["rst", "clk", "a"]);
  });
});
