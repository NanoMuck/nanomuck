// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import counter from "../../../e2e/fixtures/wave/real/counter.vcd?raw";
import glitches from "../__fixtures__/vcd/21-glitches.vcd?raw";
import xz from "../__fixtures__/vcd/11-values-xz.vcd?raw";
import { click, mountDocument, type Mounted } from "./doc-support";
import { cursorLine, key, makeSimpleVcd, messageOf, selectKeys, setCursor, slider } from "./digital-support";

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; document.body.replaceChildren(); });

const CLK = "TOP.counter_tb.clk";
const COUNT = "TOP.counter_tb.count [7:0]";

describe("W4-A3 the second cursor, its delta and the clock (MRK-02)", () => {
  it("W4-A3 C adds B one clock period after A and the status reads A, B, delta, frequency and the rising edges of the clock", async () => {
    mounted = await mountDocument({ source: counter });
    const { host, store } = mounted;
    await setCursor(store, 100000);
    expect(cursorLine(host)).toBe("Cursor 100 ns");
    await key(host, "c");
    expect(store.getState().cursors).toMatchObject({ a: 100000, b: 110000, active: "b" });
    expect(cursorLine(host)).toBe("A 100 ns  B 110 ns  Δ 10 ns · 100 MHz · 1 rising edge of clk");
    // The same line for a B placed by hand (Shift+click does exactly this dispatch).
    await setCursor(store, 110000, "b");
    expect(cursorLine(host)).toBe("A 100 ns  B 110 ns  Δ 10 ns · 100 MHz · 1 rising edge of clk");
    // C again swaps the active cursor, Shift+C removes the second one and the status goes back to one cursor.
    await key(host, "c");
    expect(store.getState().cursors.active).toBe("a");
    expect(messageOf(host)).toBe("Cursor A is active");
    await key(host, "C", { shiftKey: true });
    expect(store.getState().cursors.b).toBeNull();
    expect(cursorLine(host)).toBe("Cursor 100 ns");
  });

  it("W4-A3 a regular clock adds the fractional cycles, a zero distance reads a dash, a negative delta keeps its sign", async () => {
    mounted = await mountDocument({ source: counter });
    const { host, store } = mounted;
    await setCursor(store, 100000);
    await setCursor(store, 112500, "b");
    expect(cursorLine(host)).toBe("A 100 ns  B 112.5 ns  Δ 12.5 ns · 80 MHz · 1 rising edge of clk = 1.25 cycles");
    await setCursor(store, 100000, "b");
    expect(cursorLine(host)).toBe("A 100 ns  B 100 ns  Δ 0 ns · - · 0 rising edges of clk");
    await setCursor(store, 90000, "b");
    expect(cursorLine(host)).toBe("A 100 ns  B 90 ns  Δ -10 ns · 100 MHz · 1 rising edge of clk");
  });

  it("W4-A3 a gated or irregular clock shows the edge count only; the same span of a regular clock adds the fraction", async () => {
    const lines = (rises: number[]): [number, string[]][] => [[0, ["0!", "0\""]], ...rises.flatMap((t): [number, string[]][] => [[t, ["1!"]], [t + 5, ["0!"]]]), [12, ['1"']], [47, ['0"']], [83, ['1"']]]
      .sort((x, y) => (x as [number, string[]])[0] - (y as [number, string[]])[0]) as [number, string[]][];
    const merge = (steps: [number, string[]][]): [number, string[]][] => {
      const byTime = new Map<number, string[]>();
      for (const [time, content] of steps) byTime.set(time, [...(byTime.get(time) ?? []), ...content]);
      return [...byTime].sort((x, y) => x[0] - y[0]);
    };
    const vars = [{ id: "!", name: "clk" }, { id: '"', name: "en" }];
    const gated = makeSimpleVcd(vars, merge(lines([5, 15, 25, 80, 90, 100])));
    mounted = await mountDocument({ source: gated });
    await setCursor(mounted.store, 0);
    await setCursor(mounted.store, 95, "b");
    expect(cursorLine(mounted.host)).toBe("A 0 ns  B 95 ns  Δ 95 ns · 10.5263 MHz · 5 rising edges of clk");
    expect(cursorLine(mounted.host)).not.toContain("cycles");
    await mounted.unmount();

    const regular = makeSimpleVcd(vars, merge(lines([5, 15, 25, 35, 45, 55, 65, 75, 85, 95, 105])));
    mounted = await mountDocument({ source: regular });
    await setCursor(mounted.store, 0);
    await setCursor(mounted.store, 95, "b");
    expect(cursorLine(mounted.host)).toBe("A 0 ns  B 95 ns  Δ 95 ns · 10.5263 MHz · 10 rising edges of clk = 9.50 cycles");
  });

  it("W4-A3 the clock is named in the status and a menu changes it to another single-bit row", async () => {
    const steps: [number, string[]][] = [[0, ["0!", '0"']], [5, ["1!"]], [10, ["0!"]], [12, ['1"']], [15, ["1!"]], [20, ["0!"]], [25, ["1!"]], [47, ['0"']], [83, ['1"']]];
    mounted = await mountDocument({ source: makeSimpleVcd([{ id: "!", name: "clk" }, { id: '"', name: "en" }], steps) });
    const { host, store } = mounted;
    await setCursor(store, 0);
    await setCursor(store, 95, "b");
    const chip = host.querySelector<HTMLElement>(".wave-clock")!;
    expect(chip.textContent).toBe("clock: clk");
    expect(cursorLine(host)).toContain("rising edges of clk");
    await click(chip);
    const entries = [...document.body.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
    expect(entries.map((el) => (el.textContent ?? "").replace("✓", ""))).toEqual(["clk", "en"]);
    expect(entries[0]!.textContent).toContain("✓");
    await click(entries[1]!);
    expect(host.querySelector(".wave-clock")!.textContent).toBe("clock: en");
    expect(cursorLine(host)).toMatch(/ · 2 rising edges of en$/);
    expect(store.getState().digital.clockKey).toBe("top.en");
    // The Cursors menu command does the same for the selected row.
    await selectKeys(store, ["top.clk"]);
    const { commandById, runCommand } = await import("../state/commands");
    const host2 = { mode: "digital" as const, get state() { return store.getState(); }, dispatch: store.dispatch, model: null, views: [], announce: () => undefined, cancel: () => false };
    expect(runCommand(commandById("cursor.clock")!, host2).reason).toBe("Nothing is loaded yet");
  });
});

describe("W4-NAV-07 edge, change and glitch navigation", () => {
  it("W4-NAV-07 Shift+Arrow steps rising edges and Ctrl+Arrow falling edges of the selected single-bit row", async () => {
    mounted = await mountDocument({ source: counter });
    const { host, store } = mounted;
    await selectKeys(store, [CLK]);
    await setCursor(store, 100000);
    await key(host, "ArrowRight", { shiftKey: true });
    expect(store.getState().cursors.a).toBe(105000);
    expect(slider(host).getAttribute("aria-valuetext")).toBe("105 ns");
    await key(host, "ArrowRight", { ctrlKey: true });
    expect(store.getState().cursors.a).toBe(110000);
    await key(host, "ArrowLeft", { shiftKey: true });
    expect(store.getState().cursors.a).toBe(105000);
    await key(host, "ArrowLeft", { ctrlKey: true });
    expect(store.getState().cursors.a).toBe(100000);
    // Before the first edge there is none to step to, and the status says so.
    await setCursor(store, 0);
    await key(host, "ArrowLeft", { shiftKey: true });
    expect(messageOf(host)).toBe("No earlier rising edge");
    expect(store.getState().cursors.a).toBe(0);
  });

  it("W4-NAV-07 on a bus the edge commands are disabled and say why; with nothing selected they ask for a row", async () => {
    mounted = await mountDocument({ source: counter });
    const { host, store } = mounted;
    await setCursor(store, 100000);
    await key(host, "ArrowRight", { shiftKey: true });
    expect(messageOf(host)).toBe("Select a single-bit row first");
    await selectKeys(store, [COUNT]);
    await key(host, "ArrowRight", { shiftKey: true });
    expect(messageOf(host)).toBe("Edges apply to single-bit rows");
    expect(store.getState().cursors.a).toBe(100000);
  });

  it("W4-NAV-07 an edge that involves z says where it came from, and a row that changes several times at one time says glitch", async () => {
    mounted = await mountDocument({ source: xz });
    await selectKeys(mounted.store, ["top.bit"]);
    await setCursor(mounted.store, 0);
    await key(mounted.host, "ArrowRight", { shiftKey: true });
    // x to z is no edge; z to 1 is a rising edge of the Verilog rules, and it came from z.
    expect(mounted.store.getState().cursors.a).toBe(2);
    expect(messageOf(mounted.host)).toBe("rising edge from z");
    await mounted.unmount();

    mounted = await mountDocument({ source: glitches });
    await selectKeys(mounted.store, ["top.g"]);
    await setCursor(mounted.store, 0);
    await key(mounted.host, "ArrowRight");
    expect(mounted.store.getState().cursors.a).toBe(10);
    expect(messageOf(mounted.host)).toBe("glitch, 3 changes");
  });
});
