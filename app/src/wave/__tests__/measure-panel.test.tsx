// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import counter from "../../../e2e/fixtures/wave/real/counter.vcd?raw";
import xz from "../__fixtures__/vcd/11-values-xz.vcd?raw";
import { click, mountDocument, type Mounted } from "./doc-support";
import { key, selectKeys, setCursor } from "./digital-support";

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; document.body.replaceChildren(); });

const CLK = "TOP.counter_tb.clk";
const COUNT = "TOP.counter_tb.count [7:0]";
const metric = (host: ParentNode, id: string): string | undefined => host.querySelector(`[data-metric="${id}"] dd`)?.textContent ?? undefined;
const panel = (host: ParentNode): HTMLElement | null => host.querySelector<HTMLElement>('[aria-label="Measure"], [aria-label^="Measure "]');

describe("W4-A8 the pulse metrics panel (MEA-01)", () => {
  it("W4-A8 counter.vcd clk between two rising edges: period 10 ns, 100 MHz, duty 50 %, high 5 ns, low 5 ns, one cycle", async () => {
    mounted = await mountDocument({ source: counter });
    const { host, store } = mounted;
    await selectKeys(store, [CLK]);
    await setCursor(store, 105000);
    await setCursor(store, 115000, "b");
    expect(panel(host)).toBeNull();
    await key(host, "k");
    expect(panel(host)!.querySelector("h3")!.textContent).toBe("Measure clk");
    expect(metric(host, "period")).toBe("10 ns");
    expect(metric(host, "frequency")).toBe("100 MHz");
    expect(metric(host, "duty")).toBe("50 %");
    expect(metric(host, "high")).toBe("5 ns");
    expect(metric(host, "low")).toBe("5 ns");
    expect(metric(host, "cycles")).toBe("1");
    // One line: the numbers stand beside the name, and what they mean is behind the (i).
    expect(panel(host)!.children).toHaveLength(1);
    expect(panel(host)!.textContent).not.toContain("Duty is high time over the period.");
    await click(panel(host)!.querySelector('[aria-label="What the numbers mean"]')!);
    const meaning = [...document.body.querySelectorAll('[role="dialog"][aria-label="What the numbers mean"] p')].map((p) => p.textContent);
    expect(meaning[0]).toContain("Duty is high time over the period.");
    expect(meaning[1]).toContain("Cycles are the complete periods between the cursors.");
    // K again closes the panel.
    await key(host, "k");
    expect(panel(host)).toBeNull();
  });

  it("W4-A8 a single cursor shows the pulse that contains it; no cursor shows the period statistics of the view", async () => {
    mounted = await mountDocument({ source: counter });
    const { host, store } = mounted;
    await selectKeys(store, [CLK]);
    await setCursor(store, 107000);
    await setCursor(store, null, "b");
    await key(host, "k");
    expect(metric(host, "pulse")).toBe("Pulse width 5 ns (high)");
    expect(metric(host, "period")).toBeUndefined();
    await setCursor(store, 112000);
    expect(metric(host, "pulse")).toBe("Pulse width 5 ns (low)");
    await setCursor(store, null);
    expect(store.getState().cursors.a).toBeNull();
    expect(metric(host, "min")).toBe("10 ns");
    expect(metric(host, "mean")).toBe("10 ns");
    expect(metric(host, "max")).toBe("10 ns");
    expect(metric(host, "cycles")).toBe("265");
  });

  it("W4-A8 transitions that involve x or z are reported and not counted; a bus or no row says what to select", async () => {
    mounted = await mountDocument({ source: xz });
    const { host, store } = mounted;
    await selectKeys(store, ["top.bit"]);
    await setCursor(store, null);
    await key(host, "k");
    const unknown = host.querySelector(".wave-measure-unknown")!.textContent!;
    expect(unknown).toMatch(/^\d+ unknown transitions?$/);
    expect(Number.parseInt(unknown, 10)).toBeGreaterThanOrEqual(3);
    expect(host.querySelector(".wave-dock-empty")!.textContent).toBe("Fewer than two rising edges in view.");
    expect(metric(host, "period")).toBeUndefined();
    await selectKeys(store, ["top.bus [7:0]"]);
    expect(panel(host)!.textContent).toContain("Select a single-bit row to measure it.");
    await selectKeys(store, []);
    expect(panel(host)!.querySelector("h3")!.textContent).toBe("Measure");
    expect(host.querySelector(".wave-measure-unknown")).toBeNull();
  });

  it("W4-A8 the panel keeps working on a bus row selection of the counter: no numbers, only the instruction", async () => {
    mounted = await mountDocument({ source: counter });
    await selectKeys(mounted.store, [COUNT]);
    await key(mounted.host, "k");
    expect(panel(mounted.host)!.textContent).toContain("Select a single-bit row to measure it.");
    expect(mounted.host.querySelectorAll("[data-metric]").length).toBe(0);
  });
});
