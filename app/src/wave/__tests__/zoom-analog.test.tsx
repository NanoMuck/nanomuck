// @vitest-environment jsdom
// W5a-A4 (AXS-07, NAV-01, NAV-06): the wheel map, Pan and Zoom modes, box zoom, the history, the span limits, narrow documents.
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { analogActions } from "../state/slices/analog";
import { GUTTER, plotWidth } from "../ui/analog/plot";
import { MODE_KEY } from "../ui/analog";
import { NARROW, RC_TRAN, click, dispatch, mountAnalog, pointer, press, table, type Mounted } from "./analog-doc-support";

let m: Mounted | null = null;
afterEach(async () => { await m?.unmount(); m = null; });

const view = () => m!.store.getState().analog.zoom.present.x;
const span = () => view().to - view().from;
const zoomY = () => m!.store.getState().analog.zoom.present.y;
const WIDTH = 572;
const valueAt = (px: number) => view().from + ((px - GUTTER) / plotWidth(WIDTH)) * span();
/** Wheel gestures are separated in time, so each is one history step. */
const later = async () => { const now = performance.now(); while (performance.now() - now < 310) await new Promise((resolve) => setTimeout(resolve, 20)); };

async function drag(from: [number, number], to: [number, number], init: MouseEventInit = {}): Promise<void> {
  const target = m!.plot();
  await pointer(target, "pointerdown", { clientX: from[0], clientY: from[1], ...init });
  await pointer(target, "pointermove", { clientX: (from[0] + to[0]) / 2, clientY: (from[1] + to[1]) / 2, ...init });
  await pointer(target, "pointermove", { clientX: to[0], clientY: to[1], ...init });
  await pointer(target, "pointerup", { clientX: to[0], clientY: to[1], ...init });
  await m!.frame();
}

describe("W5a-A4 zoom, pan and history", () => {
  it("W5a-A4 Ctrl+wheel and pinch zoom x at the pointer", async () => {
    m = await mountAnalog({ source: RC_TRAN });
    const at = 300;
    const before = valueAt(at), full = span();
    await m.wheel({ deltaY: -100, ctrlKey: true, clientX: at, clientY: 200 });
    expect(span()).toBeCloseTo(full / 1.25, 12);
    expect(valueAt(at)).toBeCloseTo(before, 12);
    // A pinch arrives as small Ctrl+wheel deltas.
    const mid = span();
    await m.wheel({ deltaY: -4, ctrlKey: true, clientX: at, clientY: 200 });
    expect(span()).toBeLessThan(mid);
    expect(valueAt(at)).toBeCloseTo(before, 12);
    expect(zoomY()).toEqual({});
  });

  it("W5a-A4 a plain wheel zooms x while the lanes fit and scrolls them when they do not; Shift+wheel pans", async () => {
    m = await mountAnalog({ source: table(["v(a)", "v(b)", "v(c)", "v(d)", "v(e)"], 200) });
    const full = span();
    await m.wheel({ deltaY: -100, clientX: 300, clientY: 200 });
    expect(span()).toBeLessThan(full);
    const zoomed = view();
    await m.wheel({ deltaY: 100, shiftKey: true, clientX: 300, clientY: 200 });
    expect(span()).toBeCloseTo(zoomed.to - zoomed.from, 12);
    expect(view().from).not.toBe(zoomed.from);
    await dispatch(m, analogActions.onePerTrace());
    const held = view();
    await m.wheel({ deltaY: 120, clientX: 300, clientY: 200 });
    expect(m.store.getState().analog.scroll).toBe(120);
    expect(view()).toEqual(held);
    await m.wheel({ deltaY: 9000, clientX: 300, clientY: 200 });
    expect(m.store.getState().analog.scroll).toBe(5 * 96 - (360 - 28));
  });

  it("W5a-A4 the wheel over the axis of a lane zooms the y of that lane only", async () => {
    m = await mountAnalog({ source: table(["v(a)", "i(b)"], 40) });
    const held = view();
    await m.wheel({ deltaY: -100, clientX: 30, clientY: 100 });
    expect(view()).toEqual(held);
    const lanes = m.store.getState().analog.edits.present.lanes;
    expect(Object.keys(zoomY())).toEqual([lanes[0]!.id]);
    await press(m.plot(), "a");
    expect(zoomY()).toEqual({});
  });

  it("W5a-A4 a drag pans in Pan mode and draws a box in Zoom mode; Ctrl+drag always draws the box", async () => {
    m = await mountAnalog({ source: RC_TRAN });
    await dispatch(m, analogActions.zoom(0.25, 0.5));
    const held = view();
    await drag([300, 100], [250, 100]);
    expect(span()).toBeCloseTo(held.to - held.from, 12);
    expect(view().from).toBeCloseTo(held.from + (50 / plotWidth(WIDTH)) * (held.to - held.from), 12);
    expect(zoomY()).toEqual({});
    // One drag is one history step.
    await press(m.plot(), "Backspace");
    expect(view()).toEqual(held);
    const toggle = m.host.querySelector<HTMLButtonElement>('[data-command="analog.mode"]')!;
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    await press(m.plot(), "Z", { shiftKey: true });
    expect(m.store.getState().analog.mode).toBe("region");
    expect(m.host.querySelector('[data-command="analog.mode"]')!.getAttribute("aria-pressed")).toBe("true");
    const [x0, x1] = [valueAt(200), valueAt(400)];
    await drag([200, 60], [400, 140]);
    expect(view().from).toBeCloseTo(x0, 12);
    expect(view().to).toBeCloseTo(x1, 12);
    expect(Object.keys(zoomY())).toHaveLength(1);
    const [lo, hi] = Object.values(zoomY())[0]!;
    expect(hi - lo).toBeLessThan(1.5);
    await press(m.plot(), "Z", { shiftKey: true });
    await press(m.plot(), "f");
    const full = span();
    await drag([250, 60], [350, 120], { ctrlKey: true });
    expect(span()).toBeCloseTo((100 / plotWidth(WIDTH)) * full, 9);
  });

  it("W5a-A4 the Pan or Zoom mode is remembered for the viewer", async () => {
    window.localStorage.setItem(MODE_KEY, "region");
    m = await mountAnalog({ source: RC_TRAN });
    expect(m.store.getState().analog.mode).toBe("region");
    await click(m.host.querySelector('[data-command="analog.mode"]')!);
    expect(window.localStorage.getItem(MODE_KEY)).toBe("pan");
  });

  it("W5a-A4 Backspace and Shift+Backspace walk a history of 50 views; a double-click autoscales and fits", async () => {
    m = await mountAnalog({ source: table(["v(a)"], 100_000, (_c, i) => Math.sin(i / 100)) });
    const full = view();
    const spans: number[] = [];
    for (let i = 0; i < 55; i++) { spans.push(span()); await press(m.plot(), i % 2 === 0 ? "+" : "-"); }
    expect(m.store.getState().analog.zoom.past).toHaveLength(50);
    const last = view();
    for (let i = 0; i < 50; i++) await press(m.plot(), "Backspace");
    expect(span()).toBeCloseTo(spans[5]!, 12);
    await press(m.plot(), "Backspace");
    expect(span()).toBeCloseTo(spans[5]!, 12);
    for (let i = 0; i < 50; i++) await press(m.plot(), "Backspace", { shiftKey: true });
    expect(view()).toEqual(last);
    await m.wheel({ deltaY: -100, clientX: 30, clientY: 100 });
    await act(async () => { m!.plot().dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 300, clientY: 100 })); });
    expect(view()).toEqual(full);
    expect(zoomY()).toEqual({});
  });

  it("W5a-A4 the x span stops at 8 sample spacings and at four times the trace; pan, ends and cursors", async () => {
    m = await mountAnalog({ source: RC_TRAN });
    for (let i = 0; i < 60; i++) await press(m.plot(), "+");
    expect(span()).toBeCloseTo(8 * 1e-5, 12);
    await later();
    for (let i = 0; i < 60; i++) await press(m.plot(), "-");
    expect(span()).toBeCloseTo(4e-3, 12);
    await press(m.plot(), "f");
    expect(span()).toBeCloseTo(1.04e-3, 12);
    await dispatch(m, analogActions.zoom(0.1, 0.5));
    await press(m.plot(), "Home");
    expect(view().from).toBeCloseTo(0, 12);
    await press(m.plot(), "End");
    expect(view().to).toBeCloseTo(1e-3, 12);
    const at = view();
    await press(m.plot(), "PageUp");
    expect(view().from).toBeCloseTo(at.from - 0.9 * (at.to - at.from), 12);
    await dispatch(m, analogActions.cursor("a", 2e-4), analogActions.cursor("b", 6e-4));
    await press(m.plot(), "z");
    expect(view().from).toBeCloseTo(2e-4 - 0.02 * 4e-4, 12);
    expect(view().to).toBeCloseTo(6e-4 + 0.02 * 4e-4, 12);
  });

  it("W5a-A4 the plot fills the document from 360 px; the legend becomes the Traces popover", async () => {
    m = await mountAnalog({ source: RC_TRAN }, { sizes: NARROW });
    const canvas = m.host.querySelector<HTMLCanvasElement>('canvas[role="img"]')!;
    expect(canvas.width).toBe(360);
    expect(canvas.getAttribute("style")).toBeNull();
    expect(m.host.querySelector(".wave-legend")).toBeNull();
    const button = () => m!.host.querySelector<HTMLButtonElement>('[data-tool="signals"]')!;
    expect(button().textContent).toBe("Traces (2 of 2)");
    expect(button().getAttribute("aria-expanded")).toBe("false");
    await click(button());
    const popover = m.host.querySelector('[role="dialog"][aria-label="Traces"]')!;
    expect(popover.querySelectorAll(".wave-legend-row")).toHaveLength(2);
    await press(popover.querySelector("input")!, "Escape");
    expect(m.host.querySelector(".wave-legend")).toBeNull();
    // Every command keeps a menu path in the narrow strip.
    await click(m.host.querySelector('[data-tool="more"]')!);
    const menu = m.host.querySelector('[role="menu"]')!.textContent!;
    for (const title of ["Zoom in", "Log X axis", "One lane per trace", "Axis range", "Previous view", "Next sample", "Shortcuts"]) expect(menu).toContain(title);
  });

  it("W5a-A4 a document under 300 by 160 px asks to be made larger", async () => {
    m = await mountAnalog({ source: RC_TRAN }, { sizes: { doc: { w: 280, h: 150 }, pane: { w: 280, h: 100 } }, wait: () => document.body.textContent!.includes("Make this panel larger") });
    expect(m.host.querySelector("canvas")).toBeNull();
  });
});
