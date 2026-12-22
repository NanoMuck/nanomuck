// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
// @ts-ignore Node built-ins have no types in this app's tsconfig (see ui/ui.tokens.test.ts); the tests run in Node.
import { appendFileSync } from "node:fs";
import counter from "../../../e2e/fixtures/wave/real/counter.vcd?raw";
import type { Store } from "../model/types";
import { changeAt, nextEdge, type ProbeCounter } from "../query/digital";
import { compilePattern, countMatches, findValue, type SearchCounter } from "../query/search";
import { mountDocument, type Mounted } from "./doc-support";
import { dispatch, key, selectKeys, setCursor } from "./digital-support";

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; document.body.replaceChildren(); });

const elements = (host: ParentNode): number => host.querySelectorAll("*").length;
// Set W4_BUDGET_LOG to a file name to keep the measured figures of a run; without it nothing is written.
const record = (id: string, values: Record<string, number | string>): void => {
  const path = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.W4_BUDGET_LOG;
  if (path) appendFileSync(path, `W4-BUDGET ${id} ${JSON.stringify(values)}
`);
};
const ceilLog2 = (n: number): number => Math.ceil(Math.log2(Math.max(2, n)));

describe("W4-B10 the DOM stays small with the digital panels open", () => {
  it("W4-B10 the default document of counter.vcd has at most 600 elements, an open marker table adds at most 100 rows", async () => {
    mounted = await mountDocument({ source: counter }, { sizes: { doc: { w: 1000, h: 600 }, pane: { w: 600, h: 440 } } });
    const { host, store } = mounted;
    const base = elements(host);
    expect(base).toBeLessThanOrEqual(600);
    // Everything of W4 at once: an expanded 8-bit bus, a group, 150 markers and their table (100 rows), the find box, the measure panel.
    await selectKeys(store, ["TOP.counter_tb.count [7:0]"]);
    await key(host, "e");
    await selectKeys(store, ["TOP.counter_tb.clk", "TOP.counter_tb.rst_n"]);
    await key(host, "g", { ctrlKey: true });
    await dispatch(store, { type: "markers/set", markers: Array.from({ length: 150 }, (_, i) => ({ name: `m${i + 1}`, time: i * 1000 })) });
    await setCursor(store, 105000);
    await key(host, "M", { shiftKey: true });
    await key(host, "v");
    await key(host, "k");
    const busy = elements(host);
    const rows = host.querySelectorAll("table.wave-table tbody tr[data-marker]").length;
    expect(rows).toBe(100);
    record("B10", { defaultDocument: base, withEverythingOpen: busy, markerRows: rows, addedByTable: busy - base });
    // The rows of the list are still only the visible ones: the dock adds its panels and at most 100 table rows of six elements each.
    expect(busy - base).toBeLessThanOrEqual(100 * 6 + 120);
  });
});

/** A synthetic store of `n` changes: times 10 ticks apart, one 4-bit value per change cycling 0 to 14 (so 0xF never occurs). */
function bus(n: number): { times: Float64Array; store: Store } {
  const times = new Float64Array(n);
  const ts = new Uint32Array(n);
  const words = new Uint32Array(n);
  for (let i = 0; i < n; i++) { times[i] = i * 10; ts[i] = i; words[i] = i % 15; }
  return { times, store: { kind: "vec", n, ts, words, stride: 1 } };
}

describe("W4-B18 value search and edge steps count their work", () => {
  it("W4-B18 a search that finds nothing over 1 M changes compares each change once; counting matches is one pass", () => {
    const { times, store } = bus(1_000_000);
    const pattern = compilePattern("0xF", { radix: "hex", width: 4, kind: "vec" });
    const counter: SearchCounter = { comparisons: 0 };
    const t0 = performance.now();
    const none = findValue(times, store, 4, pattern, -Infinity, "forward", { wrap: false, counter });
    const searchMs = performance.now() - t0;
    expect(none).toBeNull();
    expect(counter.comparisons).toBeLessThanOrEqual(1_000_000 + 1);
    const hits = compilePattern("0x7", { radix: "hex", width: 4, kind: "vec" });
    const counted: SearchCounter = { comparisons: 0 };
    const t1 = performance.now();
    const found = countMatches(store, 4, hits, 1_000_000, counted);
    const countMs = performance.now() - t1;
    expect(found.count).toBe(Math.floor(1_000_000 / 15) + (1_000_000 % 15 > 7 ? 1 : 0));
    expect(counted.comparisons).toBeLessThanOrEqual(1_000_000 + 1);
    record("B18-search", { changes: 1_000_000, comparisons: counter.comparisons, searchMs: Math.round(searchMs * 10) / 10, countMs: Math.round(countMs * 10) / 10 });
  });

  it("W4-B18 an edge step over 10 M changes takes at most 2 * ceil(log2 n) + 2 probes", () => {
    const n = 10_000_000;
    const times = new Float64Array(n);
    const ts = new Uint32Array(n);
    const state = new Uint8Array(n);
    for (let i = 0; i < n; i++) { times[i] = i * 5; ts[i] = i; state[i] = i & 1; }
    const store: Store = { kind: "bit", n, ts, state };
    const counter: ProbeCounter = { probes: 0 };
    const worst: number[] = [];
    const t0 = performance.now();
    for (const from of [-Infinity, 7_000_000, 24_999_990, 49_999_000]) {
      counter.probes = 0;
      const hit = nextEdge(times, store, from, "rise", "verilog", counter);
      worst.push(counter.probes);
      expect(hit === null || hit.time > from).toBe(true);
    }
    const ms = performance.now() - t0;
    for (const probes of worst) expect(probes).toBeLessThanOrEqual(2 * ceilLog2(n) + 2);
    record("B18-edge", { changes: n, probes: worst.join(","), bound: 2 * ceilLog2(n) + 2, ms: Math.round(ms * 100) / 100 });
  });
});

describe("W4-B12 a readout of 100 rows over 10 M changes", () => {
  it("W4-B12 every row is one binary search: at most 2 * ceil(log2 n) + 2 probes each", () => {
    const n = 10_000_000;
    const times = new Float64Array(n);
    const ts = new Uint32Array(n);
    const state = new Uint8Array(n);
    for (let i = 0; i < n; i++) { times[i] = i * 5; ts[i] = i; state[i] = i & 1; }
    const store: Store = { kind: "bit", n, ts, state };
    const counter: ProbeCounter = { probes: 0 };
    let worst = 0;
    const t0 = performance.now();
    for (let row = 0; row < 100; row++) {
      counter.probes = 0;
      expect(changeAt(times, store, 1_234_567 + row * 100_003, counter)).toBeGreaterThanOrEqual(0);
      worst = Math.max(worst, counter.probes);
    }
    const ms = performance.now() - t0;
    expect(worst).toBeLessThanOrEqual(2 * ceilLog2(n) + 2);
    record("B12", { rows: 100, changesPerRow: n, worstProbesPerRow: worst, bound: 2 * ceilLog2(n) + 2, ms: Math.round(ms * 100) / 100 });
  });
});
