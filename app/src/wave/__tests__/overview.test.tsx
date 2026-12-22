// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act } from "react";
import { mountDocument, pointer, press, VCD_2, type Mounted } from "./doc-support";
import { dispatch, setCursor } from "./digital-support";
import { bucketCounts } from "../ui/digital/overview";
import { mustModel, parseText } from "./tree-support";

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; document.body.replaceChildren(); });

const bar = (host: ParentNode): HTMLElement | null => host.querySelector<HTMLElement>('[role="scrollbar"]');

describe("W4-NAV-08 the overview strip", () => {
  it("W4-NAV-08 the bucket counts add up to the changes and put each change in the bucket of its time", () => {
    const model = mustModel(parseText(VCD_2));
    const stores = model.stores;
    const total = stores.reduce((sum, store) => sum + store.n, 0);
    const counts = bucketCounts(model.times, stores, 0, 20, 4);
    expect([...counts].reduce((a, b) => a + b, 0)).toBe(total);
    // clk and count both change at 0, 5, 10, 15 and 20: the buckets [0,5), [5,10), [10,15) hold one change of each, the last one two of each.
    expect([...counts]).toEqual([2, 2, 2, 4]);
  });

  it("W4-NAV-08 it is one scrollbar whose value is the window position; arrows, Home and a click pan the view and never step the cursor", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    const { host, store } = mounted;
    const strip = bar(host)!;
    expect(strip.getAttribute("aria-label")).toBe("Time overview");
    expect(strip.getAttribute("aria-orientation")).toBe("horizontal");
    expect(strip.getAttribute("aria-valuemin")).toBe("0");
    expect(strip.getAttribute("aria-valuemax")).toBe("100");
    expect(strip.getAttribute("aria-valuenow")).toBe("0");
    expect(strip.tabIndex).toBe(0);
    await dispatch(store, { type: "view/set", view: { from: 5, to: 10 } });
    expect(bar(host)!.getAttribute("aria-valuenow")).toBe("33");
    expect(bar(host)!.getAttribute("aria-valuetext")).toBe("33 %");

    const cursor = store.getState().cursors.a;
    const before = store.getState().view.from;
    await press(strip, "ArrowRight");
    expect(store.getState().view.from).toBeGreaterThan(before);
    expect(store.getState().cursors.a).toBe(cursor);
    await press(strip, "Home");
    expect(store.getState().view.from).toBeLessThanOrEqual(0);

    // A click outside the window centres the view there (the harness gives the strip 100 px: x 50 is the middle of 0 to 20 ns).
    await dispatch(store, { type: "view/set", view: { from: 0, to: 4 } });
    const span = store.getState().view.to - store.getState().view.from;
    await pointer(strip, "pointerdown", { clientX: 50 });
    await pointer(strip, "pointerup", { clientX: 50 });
    const view = store.getState().view;
    expect((view.from + view.to) / 2).toBeCloseTo(10, 5);
    expect(view.to - view.from).toBeCloseTo(span, 5);
  });

  it("W4-NAV-08 it draws the window, the cursors and the markers into its canvas and gives the canvas back when the document is hidden", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    const { host, store, contexts } = mounted;
    await dispatch(store, { type: "markers/set", markers: [{ name: "M1", time: 10 }] });
    await setCursor(store, 5);
    await setCursor(store, 15, "b");
    const canvas = host.querySelector<HTMLCanvasElement>("canvas.wave-overview-canvas")!;
    const ctx = contexts.get(canvas)!;
    expect(ctx.ops("fillRect").length).toBeGreaterThan(3);
    expect(ctx.ops("stroke").length).toBeGreaterThan(0);
    expect(canvas.width).toBeGreaterThan(0);
    await mounted.rerender({ hidden: true });
    expect(canvas.width).toBe(0);
    await mounted.rerender({ hidden: false });
    expect(canvas.width).toBeGreaterThan(0);
  });

  it("W4-NAV-08 a document lower than 300 px has no strip", async () => {
    mounted = await mountDocument({ source: VCD_2 }, { sizes: { doc: { w: 760, h: 280 }, pane: { w: 440, h: 160 } } });
    expect(bar(mounted.host)).toBeNull();
    await act(async () => { /* settle */ });
    expect(mounted.host.querySelector(".wave-overview-row")).toBeNull();
  });
});
