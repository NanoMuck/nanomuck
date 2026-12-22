// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWaveStore } from "../state/store";
import { HISTORY_STEPS, canRedo, canUndo, commit, createHistory, redo, undo } from "../state/history";
import { rowMenu } from "./digital-support";
import { VCD_2, click, mountDocument, press, texts, type Mounted } from "./doc-support";

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; vi.restoreAllMocks(); });

const names = (host: ParentNode) => texts(host, '[role="option"] .wave-row-name');
const option = (host: ParentNode, label: string) => [...host.querySelectorAll('[role="option"]')].find((o) => o.querySelector(".wave-row-name")?.textContent === label)!;

describe("W3b1-A5 undo and redo of view edits (SIG-15)", () => {
  it("W3b1-A5 Ctrl+Z and Ctrl+Shift+Z undo and redo a removed row", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    const host = mounted.host;
    const slider = host.querySelector('[role="slider"]')!;
    expect(names(host)).toEqual(["clk", "count [3:0]"]);
    await click(option(host, "count [3:0]"));
    await press(option(host, "count [3:0]"), "Delete");
    expect(names(host)).toEqual(["clk"]);
    await press(slider, "z", { ctrlKey: true });
    expect(names(host)).toEqual(["clk", "count [3:0]"]);
    await press(slider, "Z", { ctrlKey: true, shiftKey: true });
    expect(names(host)).toEqual(["clk"]);
    await press(slider, "z", { ctrlKey: true });
    expect(names(host)).toEqual(["clk", "count [3:0]"]);
  });

  it("W3b1-A5 a radix change is undone and redone", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    const host = mounted.host;
    const slider = host.querySelector('[role="slider"]')!;
    await press(slider, "ArrowRight");
    await click(option(host, "count [3:0]"));
    await press(option(host, "count [3:0]"), "r");
    expect(texts(host, ".wave-value")).toEqual(["0", "2"]);
    await press(slider, "z", { ctrlKey: true });
    expect(texts(host, ".wave-value")).toEqual(["0", "0x2"]);
    await press(slider, "z", { ctrlKey: true, shiftKey: true, key: "Z" });
    expect(texts(host, ".wave-value")).toEqual(["0", "2"]);
  });

  it("W3b1-A5 cursor moves and zoom are not in the history: undo leaves them where they are", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    const host = mounted.host;
    const slider = host.querySelector('[role="slider"]')!;
    await click(option(host, "clk"));
    await press(option(host, "clk"), "Delete");
    await press(slider, "ArrowRight");
    await press(slider, "+");
    const view = mounted.store.getState().view;
    expect(slider.getAttribute("aria-valuetext")).toBe("10 ns");
    await press(slider, "z", { ctrlKey: true });
    expect(names(host)).toEqual(["clk", "count [3:0]"]);
    expect(slider.getAttribute("aria-valuetext")).toBe("10 ns");
    expect(mounted.store.getState().view).toEqual(view);
    // Nothing more to undo: the cursor move and the zoom never entered the history.
    await press(slider, "z", { ctrlKey: true });
    expect(names(host)).toEqual(["clk", "count [3:0]"]);
    expect(canUndo(mounted.store.getState().edits)).toBe(false);
  });
});

describe("a removed row does not take the keyboard with it", () => {
  const all = ["clk", "count [3:0]"];
  const open = async () => { mounted = await mountDocument({ source: VCD_2 }); return mounted.host; };
  /** A click as a browser delivers it: it focuses the row too. */
  const pick = async (row: Element, init: MouseEventInit = {}) => { await act(async () => { (row as HTMLElement).focus(); }); await click(row, init); };
  /** The key goes where the keyboard is, as it does for a person. */
  const undoByKey = () => press(document.activeElement!, "z", { ctrlKey: true });

  it("after Delete the next row has the focus, and Ctrl+Z brings the row back", async () => {
    const host = await open();
    await pick(option(host, "clk"));
    await press(document.activeElement!, "Delete");
    expect(names(host)).toEqual(["count [3:0]"]);
    expect(document.activeElement).toBe(option(host, "count [3:0]"));
    await undoByKey();
    expect(names(host)).toEqual(all);
    expect(document.activeElement!.closest('[role="listbox"]')).not.toBeNull();
  });

  it("after the last row the list has the focus: Ctrl+Z works, and the arrow keys go on from there", async () => {
    const host = await open();
    await pick(option(host, "clk"));
    await pick(option(host, "count [3:0]"), { ctrlKey: true });
    await press(document.activeElement!, "Delete");
    expect(names(host)).toEqual([]);
    expect(document.activeElement).toBe(host.querySelector('[role="listbox"]'));
    await undoByKey();
    expect(names(host)).toEqual(all);
    await press(document.activeElement!, "ArrowDown");
    expect(document.activeElement!.getAttribute("role")).toBe("option");
  });

  it("also when the row with the focus was scrolled out of sight before the key", async () => {
    const wires = Array.from({ length: 40 }, (_, i) => String.fromCharCode(33 + i));
    const source = `$timescale 1ns $end\n$scope module top $end\n${wires.map((id, i) => `$var wire 1 ${id} s${i} $end`).join("\n")}\n$upscope $end\n$enddefinitions $end\n#0\n${wires.map((id) => `0${id}`).join("\n")}\n#10\n1!\n`;
    mounted = await mountDocument({ source });
    const { host, store } = mounted;
    await act(async () => { store.dispatch({ type: "pane/size", width: 600, height: 200 }); });
    const rows = () => store.getState().edits.present.rows.length, whole = rows();
    const first = host.querySelector("[data-row]")!, key = first.getAttribute("data-row");
    await pick(first);
    await press(document.activeElement!, "Delete");
    expect(rows()).toBe(whole - 1);
    const next = document.activeElement!.getAttribute("data-row");
    expect(next).not.toBe(key);
    await act(async () => { store.dispatch({ type: "scroll", top: 500 }); });
    expect(Array.from(host.querySelectorAll("[data-row]")).map((row) => row.getAttribute("data-row"))).not.toContain(next);
    expect(document.activeElement).toBe(host.querySelector('[role="listbox"]'));
    await undoByKey();
    expect(rows()).toBe(whole);
  });

  it("the same for Remove in the menu of the row", async () => {
    const host = await open();
    await pick(option(host, "count [3:0]"));
    await rowMenu(host, option(host, "count [3:0]").getAttribute("data-row")!, "Remove");
    expect(names(host)).toEqual(["clk"]);
    expect(document.activeElement).toBe(option(host, "clk"));
    await undoByKey();
    expect(names(host)).toEqual(all);
  });

  it("also in a browser that reports the lost focus while the row is taken out", async () => {
    const host = await open();
    const removeChild = Node.prototype.removeChild;
    vi.spyOn(Node.prototype, "removeChild").mockImplementation(function <T extends Node>(this: Node, child: T): T {
      if (child.contains(document.activeElement)) document.activeElement!.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      return removeChild.call(this, child) as T;
    });
    await pick(option(host, "clk"));
    await press(document.activeElement!, "Delete");
    expect(document.activeElement).toBe(option(host, "count [3:0]"));
  });

  it("takes no focus that was not in the list: after a click on empty space, or on another control", async () => {
    const host = await open();
    const remove = (label: string) => act(async () => { mounted!.store.dispatch({ type: "rows/remove", keys: [option(host, label).getAttribute("data-row")!] }); });
    await pick(option(host, "clk"));
    await act(async () => { (document.activeElement as HTMLElement).blur(); });
    await remove("clk");
    expect(document.activeElement).toBe(document.body);
    await pick(option(host, "count [3:0]"));
    const fit = host.querySelector<HTMLElement>('[data-command="time.fit"]')!;
    await act(async () => { fit.focus(); });
    await remove("count [3:0]");
    expect(names(host)).toEqual([]);
    expect(document.activeElement).toBe(fit);
  });
});

describe("W3b1-A5 the store: names, colours, order and the 50-step limit", () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ type: "signal" as const, path: `top.s${i}` }));

  it("W3b1-A5 names and colours are edits; undo restores the rows exactly", () => {
    const store = createWaveStore("digital");
    store.dispatch({ type: "model/ready", rows: rows(3), bounds: { start: 0, end: 100 }, cursor: 10 });
    const before = store.getState().edits.present.rows;
    store.dispatch({ type: "rows/names", key: "top.s1", names: { "0": "IDLE", "1": "FETCH" } });
    expect(store.getState().edits.present.rows[1]).toEqual({ type: "signal", path: "top.s1", color: 2, names: { "0": "IDLE", "1": "FETCH" }, radix: "names" });
    store.dispatch({ type: "rows/color", keys: ["top.s0", "top.s2"], color: 5 });
    store.dispatch({ type: "rows/move", keys: ["top.s2"], delta: -1 });
    expect(store.getState().edits.present.rows.map((r) => (r.type === "signal" ? r.path : ""))).toEqual(["top.s0", "top.s2", "top.s1"]);
    for (let i = 0; i < 3; i++) store.dispatch({ type: "history/undo" });
    expect(store.getState().edits.present.rows).toBe(before);
    expect(canRedo(store.getState().edits)).toBe(true);
    store.dispatch({ type: "history/redo" });
    expect(store.getState().edits.present.rows[1]).toMatchObject({ names: { "0": "IDLE", "1": "FETCH" } });
    // Setting the same radix again records nothing.
    store.dispatch({ type: "rows/radix", keys: ["top.s0"], radix: "bin" });
    const length = store.getState().edits.past.length;
    store.dispatch({ type: "rows/radix", keys: ["top.s0"], radix: "bin" });
    expect(store.getState().edits.past.length).toBe(length);
  });

  it("W3b1-A5 cursor, zoom, scroll and layout never reach the history", () => {
    const store = createWaveStore("digital");
    store.dispatch({ type: "model/ready", rows: rows(40), bounds: { start: 0, end: 1000 }, cursor: 10 });
    store.dispatch({ type: "pane/size", width: 600, height: 300 });
    const past = store.getState().edits.past.length;
    store.dispatch({ type: "cursor/set", time: 500 });
    store.dispatch({ type: "view/zoom", factor: 0.5, anchorPx: 100 });
    store.dispatch({ type: "view/pan", px: 40 });
    store.dispatch({ type: "scroll", top: 64 });
    store.dispatch({ type: "layout", nameWidth: 300 });
    store.dispatch({ type: "select", keys: ["top.s3"] });
    expect(store.getState().edits.past.length).toBe(past);
    expect(canUndo(store.getState().edits)).toBe(false);
    expect(store.getState().scrollTop).toBe(64);
    expect(store.getState().layout.nameWidth).toBe(300);
  });

  it("W3b1-A5 the history holds 50 steps", () => {
    let history = createHistory(0);
    for (let i = 1; i <= 80; i++) history = commit(history, i);
    expect(history.past.length).toBe(HISTORY_STEPS);
    let steps = 0;
    for (let next = undo(history); next; next = undo(next)) { steps++; history = next; }
    expect(steps).toBe(HISTORY_STEPS);
    expect(history.present).toBe(30);
    expect(redo(history)?.present).toBe(31);
    expect(commit(history, 99).future.length).toBe(0);
  });
});
