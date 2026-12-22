// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { focusableIn } from "../../ui/util";
import { NO_STORE } from "../model/packed";
import type { PackedHeader } from "../model/types";
import { activityCounts } from "../query/digital";
import { ChooseSignals, defaultChoice } from "../ui/ChooseSignals";
import { click, press } from "./doc-support";
import { mustModel, parseText } from "./tree-support";
import { makeVcd, mountTree, names } from "./tree-support";

afterEach(() => { document.body.replaceChildren(); });

const MIB = 1024 * 1024;
const TEXT = makeVcd({ scopes: [{ name: "top", signals: ["clk", "rst", "a"], children: [{ name: "sub", signals: names("w", 200) }] }], steps: 2 });
const header = (): PackedHeader => mustModel(parseText(TEXT)).header;

function Harness(props: { header: PackedHeader; budget: number; onLoad(keys: string[]): void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" id="opener" onClick={() => setOpen(true)}>Open</button>
      <ChooseSignals open={open} header={props.header} projectedAll={10 * MIB} budget={props.budget} onCancel={() => setOpen(false)} onLoad={(keys) => { setOpen(false); props.onLoad(keys); }} />
    </>
  );
}

async function mountHarness(budget: number, onLoad: (keys: string[]) => void = () => undefined) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => { root.render(<Harness header={header()} budget={budget} onLoad={onLoad} />); });
  const opener = host.querySelector<HTMLButtonElement>("#opener")!;
  opener.focus();
  await click(opener);
  return { host, opener, dialog: () => document.body.querySelector<HTMLElement>('[role="dialog"]'), unmount: async () => { await act(async () => root.unmount()); } };
}
const loadButton = () => [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent === "Load")!;

describe("W3b2-A4 Choose signals and Load more signals (PRF-05)", () => {
  it("W3b2-A4 the dialog says its strings; the top scope and the clock rows are chosen to begin with", async () => {
    const h = await mountHarness(MIB);
    const dialog = h.dialog()!;
    expect(dialog.querySelector("h2")!.textContent).toBe("Choose signals to load");
    expect(dialog.querySelector(".wave-choose-summary")!.textContent).toMatch(/^3 of 203 signals · about \d+(\.\d)? (B|KB|MB)$/);
    expect([...dialog.querySelectorAll("button")].map((b) => b.textContent).filter((t) => t === "Load" || t === "Cancel")).toEqual(["Cancel", "Load"]);
    expect(loadButton().getAttribute("aria-disabled")).toBeNull();
    const chosen = defaultChoice(header());
    expect(Array.from(chosen).reduce((n, x) => n + x, 0)).toBe(3);
    await h.unmount();
  });

  it("W3b2-A4 Load is disabled with Over the memory limit and nothing loads until the choice fits", async () => {
    const onLoad = vi.fn();
    const h = await mountHarness(100 * 1024, onLoad);
    expect(loadButton().getAttribute("aria-disabled")).toBe("true");
    expect(document.body.textContent).toContain("Over the memory limit");
    await click(loadButton());
    expect(onLoad).not.toHaveBeenCalled();
    await h.unmount();
    const fits = await mountHarness(MIB, onLoad);
    await click(loadButton());
    expect(onLoad).toHaveBeenCalledWith(["top.clk", "top.rst", "top.a"]);
    expect(fits.dialog()).toBeNull();
    await fits.unmount();
  });

  it("W3b2-A4 focus goes into the dialog, is trapped there and returns to the opener", async () => {
    const h = await mountHarness(MIB);
    const dialog = h.dialog()!;
    expect(dialog.contains(document.activeElement)).toBe(true);
    const items = focusableIn(dialog);
    items.at(-1)!.focus();
    await press(items.at(-1)!, "Tab");
    expect(document.activeElement).toBe(items[0]);
    await press(dialog, "Escape");
    expect(h.dialog()).toBeNull();
    expect(document.activeElement).toBe(h.opener);
    await h.unmount();
  });

  it("W3b2-A4 adding a signal outside the loaded subset offers Load n more signals", async () => {
    const model = mustModel(parseText(makeVcd({ scopes: [{ name: "top", signals: ["clk", "rst", "a"] }], steps: 2 }), { subset: ["top.clk"] }));
    const h = model.header;
    const notLoaded = (decl: number) => h.store[decl] === NO_STORE;
    const onAdd = vi.fn();
    const onLoadMore = vi.fn();
    const tree = await mountTree({ header: h, activity: activityCounts(model), initialHideConstants: false, notLoaded, onAdd, onLoadMore, height: 280 });
    const item = (label: string) => [...tree.host.querySelectorAll<HTMLElement>('[role="treeitem"][data-decl]')].find((el) => el.querySelector(".wave-tree-name")!.textContent === label)!;
    const dbl = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })); });
    expect(item("rst").textContent).toContain("not loaded");
    await dbl(item("rst"));
    await dbl(item("a"));
    expect(onAdd).not.toHaveBeenCalled();
    const more = tree.host.querySelector<HTMLButtonElement>('[data-action="load-more"]')!;
    expect(more.textContent).toBe("Load 2 more signals");
    await click(more);
    expect(onLoadMore).toHaveBeenCalledTimes(1);
    expect(onLoadMore.mock.calls[0]![0]).toHaveLength(2);
    expect(tree.host.querySelector('[data-action="load-more"]')).toBeNull();
    await dbl(item("clk"));
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd.mock.calls[0]![1]).toEqual({ kind: "signal", total: 1 });
    await tree.unmount();
  });
});
