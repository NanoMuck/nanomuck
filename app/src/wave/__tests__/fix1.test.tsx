// @vitest-environment jsdom
/**
 * FIX1: the defects an independent look at the digital viewer found at b18b29f (numbered as in that report). Each test
 * fails on that commit. The layout itself (surfaces, wrapping, elision) is checked in a browser by e2e/wave-fix1.spec.ts;
 * FIX1-7 (the palette) is in palette.test.ts.
 */
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { pulseMetrics } from "../query/measure-analog";
import { measurePulse } from "../query/measure-digital";
import { drawOverlay, placeFlag } from "../render/overlay";
import { drawOverview, type OverviewDrawInput } from "../render/overview";
import { drawRuler } from "../render/ruler";
import { MENU_MARGIN, placeMenu } from "../ui/ContextMenu";
import { cursorSegments } from "../ui/CursorBar";
import { overlayInput } from "../view/markers";
import { FLAG_TOP, RULER_HEIGHT } from "../view/layout";
import { cursorLine, key, makeSimpleVcd, makeVcdRaw, selectKeys, setCursor } from "./digital-support";
import { click, mountDocument, pointer, press, texts, until, type Mounted } from "./doc-support";
import { RecordingContext, frameBase } from "./render-support";
import { mountTree, mustModel, parseText } from "./tree-support";

// Vitest replaces CSS imports with an empty string, so the stylesheet is read from disk (see palette.test.ts).
// @ts-ignore
const { readFileSync } = await import("node:fs");
const waveCss = (readFileSync("src/wave/wave.css", "utf8") as string).split(String.fromCharCode(13)).join(""); // npm test runs in app/; jsdom gives no file URL
/** The declarations of the first rule whose selector is exactly `selector`. */
const rule = (selector: string): string => {
  const start = waveCss.indexOf(`\n${selector} {`);
  expect(start, `the rule ${selector}`).toBeGreaterThanOrEqual(0);
  return waveCss.slice(waveCss.indexOf("{", start) + 1, waveCss.indexOf("}", start));
};

/** A clock with rising edges at 5, 15, 25 ... ns up to `end`. */
function clockVcd(end = 2000): string {
  const steps: [number, string[]][] = [[0, ["0!"]]];
  for (let t = 5; t < end; t += 5) steps.push([t, [`${t % 10 === 5 ? 1 : 0}!`]]);
  return makeSimpleVcd([{ id: "!", name: "clk" }], steps);
}
const CLK = "top.clk";

let mounted: Mounted | null = null;
let restore: (() => void)[] = [];
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  for (const undo of restore.splice(0)) undo();
});

/** Gives a property of `target` a getter for one test (jsdom has no layout). */
function stub(target: object, name: string, get: (this: HTMLElement) => number): void {
  const before = Object.getOwnPropertyDescriptor(target, name);
  Object.defineProperty(target, name, { configurable: true, get });
  restore.push(() => { if (before) Object.defineProperty(target, name, before); else delete (target as Record<string, unknown>)[name]; });
}

const contextmenu = async (target: Element, clientX: number, clientY: number) => {
  await act(async () => { target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX, clientY })); });
};

describe("FIX1-1 the context menus have a surface and stay inside the window", () => {
  const view = { width: 1500, height: 940 };

  it("FIX1-1 placeMenu opens at the point, flips, shifts, and starts at the margin when taller than the window", () => {
    expect(placeMenu({ x: 100, y: 100 }, { width: 220, height: 300 }, view)).toEqual({ left: 100, top: 100 });
    // The reported case: a row menu of 700 px at y = 549 of 940 lost half its entries below the screen.
    expect(placeMenu({ x: 490, y: 549 }, { width: 220, height: 700 }, view)).toEqual({ left: 490, top: 940 - MENU_MARGIN - 700 });
    expect(placeMenu({ x: 1450, y: 800 }, { width: 220, height: 300 }, view), "flipped to the other side").toEqual({ left: 1230, top: 500 });
    expect(placeMenu({ x: 2, y: 600 }, { width: 220, height: 940 - 2 * MENU_MARGIN }, view)).toEqual({ left: MENU_MARGIN, top: MENU_MARGIN });
  });

  it("FIX1-1 the row menu is the kit's surface and a menu opened at y = 549 of 940 ends inside the window", async () => {
    stub(window, "innerHeight", () => 940);
    stub(HTMLElement.prototype, "offsetHeight", function () { return this.classList.contains("wave-context-menu") ? 700 : 0; });
    mounted = await mountDocument({ source: clockVcd(40) });
    await contextmenu(mounted.host.querySelector(`.wave-row[data-row="${CLK}"]`)!, 490, 549);
    const menu = mounted.host.querySelector<HTMLElement>(".wave-row-menu")!;
    expect([...menu.classList]).toEqual(expect.arrayContaining(["ui-menu-pop", "wave-context-menu"]));
    expect(menu.style.top).toBe("232px");
    expect(menu.querySelector('[role="menu"]')).not.toBeNull();
    await act(async () => { window.dispatchEvent(new Event("resize")); });
    expect(mounted.host.querySelector(".wave-row-menu"), "a resize closes it").toBeNull();
  });

  it("FIX1-1 the signal tree menu has the same surface and placement", async () => {
    stub(window, "innerHeight", () => 940);
    stub(HTMLElement.prototype, "offsetHeight", function () { return this.classList.contains("wave-context-menu") ? 300 : 0; });
    const model = mustModel(parseText(clockVcd(40)));
    const tree = await mountTree({ header: model.header, activity: null, initialHideConstants: false, height: 280 });
    restore.push(() => { void tree.unmount(); });
    await contextmenu(tree.host.querySelector('[role="treeitem"]')!, 40, 900);
    const menu = tree.host.querySelector<HTMLElement>(".wave-tree-menu")!;
    expect([...menu.classList]).toEqual(expect.arrayContaining(["ui-menu-pop", "wave-context-menu"]));
    expect(menu.style.top).toBe("600px");
  });

  it("FIX1-1 the menu is as tall as the window at most and scrolls inside; no local rule takes the surface away", () => {
    expect(rule(".wave-context-menu")).toContain("max-height: calc(100vh - 16px);");
    expect(waveCss).not.toMatch(/\.wave-(row|tree)-menu\s*\{/);
  });
});

describe("FIX1-2 two cursors measure between rising edges", () => {
  const model = () => mustModel(parseText(clockVcd()));
  const pair = (a: number, b: number) => { const m = model(); return measurePulse(m, m.stores[0]!, { a, b, from: 0, to: m.endTime }); };

  it("FIX1-2 cursors off the edges: an exact 10 ns clock reads 10 ns and 100 MHz", () => {
    expect(pair(386, 1845)).toMatchObject({ mode: "pair", edges: 146, cycles: 145, period: 10, frequency: 1e8, high: 5, low: 5, duty: 0.5 });
    expect(pair(1846, 386)).toMatchObject({ edges: 146, cycles: 145, period: 10 });
    expect(pair(1, 17)).toMatchObject({ edges: 2, cycles: 1, period: 10, high: 5, low: 5, duty: 0.5 });
  });

  it("FIX1-2 cursors on two rising edges give one cycle (the specification's example)", () => {
    expect(pair(105, 115)).toMatchObject({ edges: 2, cycles: 1, period: 10, frequency: 1e8, duty: 0.5 });
  });

  it("FIX1-2 one rising edge, or none, between the cursors gives no period, frequency or duty", () => {
    for (const [a, b, edges] of [[1, 12, 1], [6, 14, 0]] as const) {
      const result = pair(a, b);
      expect(result).toEqual({ mode: "pair", edges, unknownTransitions: 0 });
    }
  });

  it("FIX1-2 the panel says that two rising edges are needed; its cycle count agrees with the status line", async () => {
    mounted = await mountDocument({ source: clockVcd() });
    const { host, store } = mounted;
    await selectKeys(store, [CLK]);
    await setCursor(store, 386);
    await setCursor(store, 1845, "b");
    await key(host, "k");
    const metric = (id: string) => host.querySelector(`.wave-measure [data-metric="${id}"] dd`)?.textContent;
    expect(metric("period")).toBe("10 ns");
    expect(metric("frequency")).toBe("100 MHz");
    expect(metric("cycles")).toBe("145");
    // 146 rising edges bound 145 complete periods; the cursors are 145.9 periods apart.
    expect(cursorLine(host)).toBe("A 386 ns  B 1.845 µs  Δ 1.459 µs · 685.401 kHz · 146 rising edges of clk = 145.90 cycles");
    await setCursor(store, 1);
    await setCursor(store, 12, "b");
    expect(host.querySelector(".wave-measure")!.textContent).toContain("Two rising edges are needed between the cursors.");
    expect(host.querySelectorAll(".wave-measure [data-metric]")).toHaveLength(0);
  });

  it("FIX1-2 the analog pulse metrics already take the period between like edges, whatever the span", () => {
    const x = Float64Array.from({ length: 400 }, (_, i) => i * 0.5);
    const y = x.map((t) => ((t + 5) % 10 < 5 ? 0 : 1));
    const result = pulseMetrics(x, y, { level: 0.5, from: 3.3, to: 147.7 });
    expect(result.ok && result.period).toBeCloseTo(10, 9);
  });
});

describe("the waves keep their room when a panel opens below", () => {
  it("the ruler and three rows stay, and the panel gives way", () => {
    expect(rule(".wave-body:not(.wave-analog-body)")).toContain("min-height: min(124px, 50%);");
    expect(rule(".wave-dock")).toContain("flex: 0 1 auto;");
    expect(rule(".wave-dock")).toContain("max-height: 45%;");
  });
});

describe("FIX1-3 each measured value stands next to its label", () => {
  it("FIX1-3 the pairs are not stretched apart and the labels are capitalised", async () => {
    expect(rule(".wave-measure-row")).not.toContain("space-between");
    expect(rule(".wave-measure-list")).toContain("flex-wrap: wrap;");
    mounted = await mountDocument({ source: clockVcd(60) });
    await selectKeys(mounted.store, [CLK]);
    await setCursor(mounted.store, 5);
    await setCursor(mounted.store, 25, "b");
    await key(mounted.host, "k");
    expect(texts(mounted.host, ".wave-measure-row dt")).toEqual(["Period", "Frequency", "Duty", "High", "Low", "Cycles"]);
  });
});

describe("FIX1-4 the status line fits by priority and cuts no value", () => {
  it("FIX1-4 the cursor line splits into parts that can be left out one by one", () => {
    const line = "A 386 ns  B 1.845 µs  Δ 1.459 µs · 685.401 kHz · 146 rising edges of clk = 145.90 cycles";
    expect(cursorSegments(line)).toEqual(["A 386 ns", "  B 1.845 µs", "  Δ 1.459 µs", " · 685.401 kHz", " · 146 rising edges of clk = 145.90 cycles"]);
    expect(cursorSegments("Cursor 75.3 ns")).toEqual(["Cursor 75.3 ns"]);
  });

  it("FIX1-4 values out of view are counted in +N more, which stands with the clock chip outside the clipped line", async () => {
    // Every pair after the second has wrapped to the hidden line.
    stub(HTMLElement.prototype, "offsetTop", function () {
      if (!this.hasAttribute("data-pair")) return 0;
      return [...this.parentElement!.querySelectorAll("[data-pair]")].indexOf(this) < 2 ? 0 : 40;
    });
    const signals = Array.from({ length: 6 }, (_, i) => ({ id: String.fromCharCode(35 + i), name: i === 0 ? "clk" : `s${i}` }));
    const steps: [number, string[]][] = [0, 5, 10, 15].map((t, k) => [t, signals.map((v, i) => `${(k + i) & 1}${v.id}`)]);
    mounted = await mountDocument({ source: makeSimpleVcd(signals, steps) });
    const bar = mounted.host.querySelector(".wave-cursor-bar")!;
    const fit = bar.querySelector(".wave-fit")!;
    expect(fit.querySelectorAll("[data-pair]")).toHaveLength(4);
    const more = bar.querySelector(".wave-more")!;
    expect(more.textContent).toBe("+4 more"); // two beyond the four pairs and two that do not fit
    expect(fit.contains(more)).toBe(false);
    expect(fit.contains(bar.querySelector(".wave-clock"))).toBe(false);
    expect(fit.nextElementSibling).toBe(more);
    expect(rule(".wave-fit,\n.wave-status-fit")).toMatch(/flex-wrap: wrap;[\s\S]*overflow: hidden;/);
    expect(mounted.host.querySelector(".wave-status-fit > .wave-status")).not.toBeNull();
  });
});

describe("FIX1-5 the flags say which cursor they are and cover no label", () => {
  it("FIX1-5 the flags are labelled A and B, lie below the tick labels and do not cover one another", () => {
    const base = frameBase(800, 200);
    const input = overlayInput({
      base, view: { from: 0, to: 800 }, timescale: { count: 1, unit: "ns" },
      cursors: { a: 300, b: 310, active: "b", snap: true }, markers: [{ name: "M1", time: 296 }],
    });
    expect(input.cursors.map((cursor) => cursor.label)).toEqual(["A 300 ns", "B 310 ns"]);
    const ctx = new RecordingContext();
    drawOverlay(ctx, input);
    const boxes = ctx.ops("fillRect").map((call) => call.args as number[]);
    expect(boxes).toHaveLength(3);
    for (const [, top, , height] of boxes) {
      expect(top).toBeGreaterThanOrEqual(FLAG_TOP);
      expect(top! + height!).toBeLessThan(RULER_HEIGHT);
    }
    const spans = boxes.map(([left, , width]) => [left!, left! + width!]).sort((p, q) => p[0]! - q[0]!);
    for (let i = 1; i < spans.length; i++) expect(spans[i]![0]).toBeGreaterThan(spans[i - 1]![1]!);
    const ruler = new RecordingContext();
    drawRuler(ruler, { ...base, height: RULER_HEIGHT, layer: "ruler", ticks: [{ x: 100, label: "100", major: true }], unit: "ns" });
    for (const call of ruler.ops("fillText")) expect((call.args[2] as number) + base.font.size / 2).toBeLessThanOrEqual(FLAG_TOP);
  });

  it("FIX1-5 a flag with no free place keeps its own", () => {
    const taken = [{ left: 0, right: 100 }];
    expect(placeFlag(10, 80, 100, taken)).toBe(10);
  });

  it("FIX1-5 the value column names the cursor it reads", async () => {
    mounted = await mountDocument({ source: clockVcd(60) });
    const { host, store } = mounted;
    const head = () => host.querySelector(".wave-values-head")!.textContent;
    await setCursor(store, null);
    await setCursor(store, null, "b");
    expect(head()).toBe("Value at start");
    await setCursor(store, 7);
    expect(head()).toBe("Value at A");
    await setCursor(store, 12, "b");
    expect(head()).toBe("Value at B");
  });
});

describe("FIX1-6 a wide value is elided in the middle and shown whole on hover and focus", () => {
  const WIDE_HEX = "0x02E76FD575FDAD502188";
  const source = makeVcdRaw(["$var wire 80 ! acc [79:0] $end", "$var wire 1 # s $end"], [[0, [`b${BigInt(WIDE_HEX).toString(2).padStart(80, "0")} !`, "0#"]], [10, ["1#"]], [20, ["b0 !"]]]);

  it("FIX1-6 head and tail keep the whole text; the row's focus and the pointer show it; Escape puts it away", async () => {
    mounted = await mountDocument({ source });
    const { host } = mounted;
    const row = host.querySelector<HTMLElement>('.wave-row[data-row^="top.acc"]')!;
    const cell = host.querySelector<HTMLElement>('.wave-value[data-row^="top.acc"]')!;
    expect(cell.textContent).toBe(WIDE_HEX);
    expect(cell.querySelector(".wave-value-head")).not.toBeNull();
    expect(cell.querySelector(".wave-value-tail")!.textContent).toBe(WIDE_HEX.slice(-5));
    const tip = () => host.querySelector(".wave-value-full");
    expect(tip()).toBeNull();
    await act(async () => { row.focus(); });
    expect(tip()!.textContent).toBe(WIDE_HEX);
    expect(tip()!.getAttribute("role")).toBe("tooltip");
    await press(row, "Escape");
    expect(tip()).toBeNull();
    await act(async () => { row.blur(); });
    await pointer(cell, "pointerover" as "pointermove");
    expect(tip()!.textContent).toBe(WIDE_HEX);
    await pointer(cell, "pointerout" as "pointermove");
    expect(tip()).toBeNull();
    // A short value is plain text and shows nothing more.
    expect(host.querySelector('.wave-value[data-row="top.s"]')!.children).toHaveLength(0);
  });
});

describe("FIX1-8 pressed tools, a readable overview strip and thin dividers", () => {
  it("FIX1-8 the Measure panel and Add signals buttons are pressed while their panel is open", async () => {
    mounted = await mountDocument({ source: clockVcd(60) });
    const { host } = mounted;
    const measure = () => host.querySelector('[data-command="view.measure"]')!;
    expect(measure().getAttribute("aria-pressed")).toBe("false");
    await click(measure());
    expect(measure().getAttribute("aria-pressed")).toBe("true");
    await click(measure());
    expect(measure().getAttribute("aria-pressed")).toBe("false");
    const signals = () => host.querySelector('[data-tool="signals"]')!;
    expect(signals().getAttribute("aria-pressed")).toBe(signals().getAttribute("aria-expanded"));
    const before = signals().getAttribute("aria-pressed");
    await click(signals());
    await until(() => signals().getAttribute("aria-pressed") !== before);
    expect(signals().getAttribute("aria-pressed")).toBe(signals().getAttribute("aria-expanded"));
    expect(rule(".wave-toolbar .wave-tool[aria-pressed=\"true\"]")).toContain("border-color: var(--wave-focus);");
  });

  it("FIX1-8 the overview bars differ with the activity, in the activity colour, and an even trace is not a solid band", () => {
    const base = frameBase(400, 28);
    const bars = (buckets: number[]) => {
      const input: OverviewDrawInput = { ...base, layer: "overview", buckets, window: { x0: 0, x1: 40 }, cursors: [], markers: [], flag: null };
      const ctx = new RecordingContext();
      drawOverview(ctx, input);
      return ctx.ops("fillRect").filter((call) => call.fillStyle === base.palette.density).map((call) => call.args as number[]);
    };
    const mixed = bars([100, 101, 140, 120]);
    expect(mixed).toHaveLength(4);
    expect(mixed[2]![3]! - mixed[0]![3]!).toBeGreaterThanOrEqual(15);
    expect(mixed[0]![2], "a gap between neighbouring bars").toBeLessThan(100);
    const even = bars(Array.from({ length: 100 }, () => 100));
    for (const bar of even) expect(bar[3]).toBeLessThanOrEqual(16);
    expect(even[0]![0]! + even[0]![2]!).toBeLessThan(even[1]![0]!);
  });

  it("FIX1-8 a column divider is one thin token line", () => {
    expect(rule(".wave-splitter")).toContain("border-left: 1px solid var(--wave-lane-sep);");
    expect(rule(".wave-splitter")).toContain("background: transparent;");
  });
});
