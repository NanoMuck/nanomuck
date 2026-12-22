// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act } from "react";
import { VCD_2, click, mountDocument, pointer, press, type Mounted } from "./doc-support";

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; });

const wave = (host: ParentNode) => host.querySelector(".wave-pane")!;

describe("W3b1-A6 Esc cancels in a stated order and bubbles when nothing is left", () => {
  it("W3b1-A6 a drag, then the second cursor, then the selection, then Esc bubbles to the shell", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    const { host, store } = mounted;
    const slider = host.querySelector('[role="slider"]')!;
    // A selection, a second cursor (Shift+click on the pane) and a drag in progress.
    await click([...host.querySelectorAll('[role="option"]')][0]!);
    expect(store.getState().selection.length).toBe(1);
    await pointer(wave(host), "pointerdown", { clientX: 200, clientY: 100, shiftKey: true });
    await pointer(wave(host), "pointerup", { clientX: 200, clientY: 100, shiftKey: true });
    expect(store.getState().cursors.b).not.toBeNull();
    await pointer(wave(host), "pointerdown", { clientX: 100, clientY: 100 });
    await pointer(wave(host), "pointermove", { clientX: 140, clientY: 100 });

    const bubbled: KeyboardEvent[] = [];
    const listener = (event: Event) => bubbled.push(event as KeyboardEvent);
    document.addEventListener("keydown", listener);
    try {
      // 1. The drag goes first: the pointer-up that follows is no click and moves nothing.
      const cursorA = store.getState().cursors.a;
      let event = await press(slider, "Escape");
      expect(event.defaultPrevented).toBe(true);
      expect(store.getState().cursors.b).not.toBeNull();
      expect(store.getState().selection.length).toBe(1);
      await pointer(wave(host), "pointerup", { clientX: 140, clientY: 100 });
      expect(store.getState().cursors.a).toBe(cursorA);
      // 2. The second cursor.
      event = await press(slider, "Escape");
      expect(event.defaultPrevented).toBe(true);
      expect(store.getState().cursors.b).toBeNull();
      expect(store.getState().selection.length).toBe(1);
      // 3. The selection.
      event = await press(slider, "Escape");
      expect(event.defaultPrevented).toBe(true);
      expect(store.getState().selection.length).toBe(0);
      // 4. Nothing left: the event is not consumed and reaches the shell.
      const before = bubbled.length;
      event = await press(slider, "Escape");
      expect(event.defaultPrevented).toBe(false);
      expect(bubbled.length).toBe(before + 1);
    } finally { document.removeEventListener("keydown", listener); }
  });

  it("the note under a resting pointer goes with Esc, and the key still reaches the shell", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    const { host } = mounted;
    await pointer(wave(host), "pointermove", { clientX: 200, clientY: 60 });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 700)); });
    expect(host.querySelector(".wave-tooltip")).not.toBeNull();
    const event = await press(host.querySelector(".wave-root")!, "Escape");
    expect(host.querySelector(".wave-tooltip")).toBeNull();
    expect(event.defaultPrevented).toBe(false);
  });

  it("W3b1-A6 Esc closes the row menu before it cancels anything else", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    const { host, store } = mounted;
    const row = [...host.querySelectorAll('[role="option"]')][1]!;
    await act(async () => { row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 })); });
    expect(host.querySelector('[role="menu"]')).not.toBeNull();
    expect(store.getState().selection.length).toBe(1);
    const menuItem = host.querySelector('[role="menu"] [role="menuitemcheckbox"], [role="menu"] [role="menuitem"]')!;
    const event = await press(menuItem, "Escape");
    expect(event.defaultPrevented).toBe(true);
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(store.getState().selection.length).toBe(1);
  });
});

describe("W3b1-A6 a hidden document releases its canvases; a lost context recovers", () => {
  it("W3b1-A6 hidden: the backing stores go back, nothing is drawn, shown again it redraws at once", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    const { host, frames, store, contexts } = mounted;
    // W4 adds the overview strip, a third canvas of its own; this test is about the two canvases of the wave pane.
    const canvases = [...host.querySelectorAll<HTMLCanvasElement>("canvas.wave-canvas, canvas.wave-overlay")];
    expect(canvases.length).toBe(2);
    for (const canvas of canvases) { expect(canvas.width).toBe(440); expect(canvas.height).toBe(300); }
    const drawing = contexts.get(canvases[0]!)!;
    expect(drawing.calls.length).toBeGreaterThan(0);

    await mounted.rerender({ hidden: true });
    for (const canvas of canvases) { expect(canvas.width).toBe(0); expect(canvas.height).toBe(0); }
    const before = drawing.calls.length;
    store.dispatch({ type: "cursor/set", time: 10 });
    await act(async () => { frames.flush(); });
    expect(frames.queued).toBe(0);
    expect(drawing.calls.length).toBe(before);

    await mounted.rerender({ hidden: false });
    for (const canvas of canvases) { expect(canvas.width).toBe(440); expect(canvas.height).toBe(300); }
    await act(async () => { frames.flush(); });
    expect(drawing.calls.length).toBeGreaterThan(before);
  });

  it("W3b1-A6 contextlost stops drawing and contextrestored draws again", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    const { host, frames, store, contexts } = mounted;
    const canvas = host.querySelector("canvas")!;
    const drawing = contexts.get(canvas)!;
    await act(async () => { canvas.dispatchEvent(new Event("contextlost", { cancelable: true })); });
    await act(async () => { frames.flush(); });
    const lost = drawing.calls.length;
    store.dispatch({ type: "cursor/set", time: 10 });
    await act(async () => { frames.flush(); });
    expect(drawing.calls.length).toBe(lost);
    await act(async () => { canvas.dispatchEvent(new Event("contextrestored")); });
    await act(async () => { frames.flush(); });
    expect(drawing.calls.length).toBeGreaterThan(lost);
  });
});
