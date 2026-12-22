// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act } from "react";
import { click, mountDocument, press, type Mounted } from "./doc-support";
import { key, makeVcdRaw, messageOf, selectKeys, setCursor } from "./digital-support";
import { typeInto } from "./tree-support";

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; document.body.replaceChildren(); });

const DECLS = ["$var wire 4 ! count [3:0] $end", '$var wire 1 " sig $end', "$var wire 1 # other $end"];
/** `count` enters 0x0F at 20, 40 and 60; `sig` goes x at 35; `other` goes z at 55. */
const FIND_VCD = makeVcdRaw(DECLS, [
  [0, ["b0000 !", '0"', "0#"]], [5, ['1"']], [10, ["b0011 !"]], [20, ["b1111 !"]], [25, ["1#"]], [30, ["b0111 !"]], [35, ['x"']], [40, ["b1111 !"]], [45, ['0"']],
  [50, ["b0000 !"]], [55, ["z#"]], [60, ["b1111 !"]], [65, ["0#"]], [70, ["b0001 !"]],
]);

const COUNT = "top.count [3:0]";
const text = (host: ParentNode, selector: string): string => host.querySelector(selector)?.textContent ?? "";
const finder = (host: ParentNode): HTMLInputElement => host.querySelector<HTMLInputElement>('input[aria-label="Value to find"]')!;

async function openFind(host: ParentNode, pattern: string): Promise<HTMLInputElement> {
  await key(host, "v");
  const input = finder(host);
  expect(document.activeElement).toBe(input);
  await typeInto(input, pattern);
  return input;
}

describe("W4-A5 find value (SRC-01, SRC-05)", () => {
  it("W4-A5 V opens the box, Enter jumps to the next change into the value, Shift+Enter flips the direction, the count and the wrap message follow", async () => {
    mounted = await mountDocument({ source: FIND_VCD });
    const { host, store } = mounted;
    await selectKeys(store, [COUNT]);
    await setCursor(store, 0);
    const input = await openFind(host, "0x0F");
    await press(input, "Enter");
    expect(store.getState().cursors.a).toBe(20);
    expect(text(host, ".wave-find-count")).toBe("3 matches");
    expect(text(host, ".wave-find-note")).toBe("");
    await press(input, "Enter");
    expect(store.getState().cursors.a).toBe(40);
    await press(input, "Enter");
    expect(store.getState().cursors.a).toBe(60);
    // Past the last match the search wraps to the first one and says so.
    await press(input, "Enter");
    expect(store.getState().cursors.a).toBe(20);
    expect(text(host, ".wave-find-note")).toBe("Wrapped to the first match");
    expect(messageOf(host)).toBe("3 matches · Wrapped to the first match");
    // Shift+Enter goes the other way: before the first match it wraps to the last.
    await press(input, "Enter", { shiftKey: true });
    expect(store.getState().cursors.a).toBe(60);
    expect(text(host, ".wave-find-note")).toBe("Wrapped to the last match");
    await press(input, "Enter", { shiftKey: true });
    expect(store.getState().cursors.a).toBe(40);
    expect(text(host, ".wave-find-note")).toBe("");
    expect(store.getState().digital.find.direction).toBe("forward");
  });

  it("W4-A5 the direction toggle sets the direction Enter takes; F3 and Shift+F3 are always the later and the earlier match, also with the box closed", async () => {
    mounted = await mountDocument({ source: FIND_VCD });
    const { host, store } = mounted;
    await selectKeys(store, [COUNT]);
    await setCursor(store, 60);
    const input = await openFind(host, "0xF");
    await click(host.querySelector('[data-find="direction"]')!);
    expect(store.getState().digital.find.direction).toBe("backward");
    expect(host.querySelector('[data-find="direction"]')!.getAttribute("aria-label")).toBe("Direction: Backward");
    await press(input, "Enter");
    expect(store.getState().cursors.a).toBe(40);
    // Esc closes the box; the pattern stays for F3.
    await press(input, "Escape");
    expect(finder(host)).toBeNull();
    await key(host, "F3");
    expect(store.getState().cursors.a).toBe(60);
    await key(host, "F3", { shiftKey: true });
    expect(store.getState().cursors.a).toBe(40);
    await key(host, "F3", { shiftKey: true });
    expect(store.getState().cursors.a).toBe(20);
    expect(messageOf(host)).toBe("3 matches");
    await key(host, "F3", { shiftKey: true });
    expect(store.getState().cursors.a).toBe(60);
    expect(messageOf(host)).toBe("3 matches · Wrapped to the last match");
  });

  it("W4-A5 a value that is not there says so, an empty box and no row selected say what to do", async () => {
    mounted = await mountDocument({ source: FIND_VCD });
    const { host, store } = mounted;
    await key(host, "F3");
    expect(messageOf(host)).toBe("Press V and enter a value first");
    await setCursor(store, 0);
    const input = await openFind(host, "0x0F");
    await press(input, "Enter");
    expect(text(host, ".wave-find-miss")).toBe("Select a row to search");
    await selectKeys(store, [COUNT]);
    await typeInto(input, "0x0A");
    await press(input, "Enter");
    expect(text(host, ".wave-find-miss")).toBe("No match for 0x0A");
    expect(messageOf(host)).toBe("No match for 0x0A");
    expect(store.getState().cursors.a).toBe(0);
    await typeInto(input, "  ");
    await press(input, "Enter");
    expect(text(host, ".wave-find-miss")).toBe("Enter a value to find");
    // 0b is understood in a hex row too; a plain text follows the row's radix, and ? stands for one bit.
    await typeInto(input, "0b?111");
    await press(input, "Enter");
    expect(text(host, ".wave-find-miss")).toBe("");
    expect(store.getState().cursors.a).toBe(20);
    await setCursor(store, 0);
    await act(async () => { store.dispatch({ type: "rows/radix", keys: [COUNT], radix: "bin" }); });
    await typeInto(input, "?111");
    await press(input, "Enter");
    expect(store.getState().cursors.a).toBe(20);
  });

  it("the example in the field is a value that the chosen row takes", async () => {
    mounted = await mountDocument({ source: FIND_VCD });
    const { host, store } = mounted;
    await selectKeys(store, [COUNT]);
    await setCursor(store, 0);
    await key(host, "v");
    const example = () => finder(host).placeholder;
    expect(example()).toBe("Value, for example 0x3");
    await act(async () => { store.dispatch({ type: "rows/radix", keys: [COUNT], radix: "udec" }); });
    expect(example()).toBe("Value, for example 3");
    await typeInto(finder(host), "0x3");
    await press(finder(host), "Enter");
    expect(text(host, ".wave-find-count")).toBe("1 match");
    expect(store.getState().cursors.a).toBe(10);
    await act(async () => { store.dispatch({ type: "rows/names", key: COUNT, names: { "7": "SEVEN" } }); });
    expect(example()).toBe("Value, for example SEVEN");
    await selectKeys(store, ["top.sig"]);
    expect(example()).toBe("Value, for example 1");
  });

  it("W4-A5 the All rows scope searches every shown row for the first change into x or z and names the row", async () => {
    mounted = await mountDocument({ source: FIND_VCD });
    const { host, store } = mounted;
    await setCursor(store, 0);
    const input = await openFind(host, "x");
    await click(host.querySelector('[data-find="scope"]')!);
    expect(host.querySelector('[data-find="scope"]')!.getAttribute("aria-pressed")).toBe("true");
    await press(input, "Enter");
    expect(store.getState().cursors.a).toBe(35);
    expect(text(host, ".wave-find-row")).toBe("in sig");
    expect(text(host, ".wave-find-count")).toBe("1 match");
    expect(store.getState().selection).toEqual(["top.sig"]);
    await typeInto(input, "z");
    await press(input, "Enter");
    expect(store.getState().cursors.a).toBe(55);
    expect(text(host, ".wave-find-row")).toBe("in other");
    expect(messageOf(host)).toBe("1 match · in other");
  });

  it("W4-A5 more than 999 matches read 999+", async () => {
    const steps: [number, string[]][] = [[0, ["b0000 !"]]];
    for (let i = 1; i <= 2400; i++) steps.push([i * 10, [i % 2 === 1 ? "b1111 !" : "b0000 !"]]);
    mounted = await mountDocument({ source: makeVcdRaw(["$var wire 4 ! count [3:0] $end"], steps) });
    const { host, store } = mounted;
    await selectKeys(store, [COUNT]);
    await setCursor(store, 0);
    const input = await openFind(host, "0xF");
    await press(input, "Enter");
    expect(text(host, ".wave-find-count")).toBe("999+ matches");
    expect(store.getState().cursors.a).toBe(10);
  });
});
