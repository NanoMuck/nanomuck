import { describe, expect, it } from "vitest";
import type { DigitalModel, ViewRow } from "../model/types";
import { VCD_2, VCD_XZ } from "./doc-support";
import { mustModel, parseText } from "./support";
import { buildRowViews, createDeclIndex, displayNames, flatRows, readoutPairs, rowKeyOf, rowValue, shownCount, toViewState } from "../state/selectors";
import { createWaveStore } from "../state/store";
import { NAME_WIDTH, VALUE_WIDTH, moveBlock } from "../state/slices/common";

const sig = (path: string, extra: Partial<Extract<ViewRow, { type: "signal" }>> = {}): ViewRow => ({ type: "signal", path, ...extra });
const ready = (rows: ViewRow[], end = 1000) => {
  const store = createWaveStore("digital");
  store.dispatch({ type: "pane/size", width: 600, height: 300 });
  store.dispatch({ type: "model/ready", rows, bounds: { start: 0, end }, cursor: 10 });
  return store;
};
const paths = (rows: readonly ViewRow[]) => rows.map((r) => (r.type === "signal" ? r.path : r.type));

describe("a window that gets lower", () => {
  const many = (n: number) => ready(Array.from({ length: n }, (_, i) => sig(`s${i}`)));
  it("keeps the chosen row in sight when it was in sight, and scrolls to no row the person scrolled away from", () => {
    const store = many(20);
    // 300 px: the ruler and 8.5 rows. The seventh row is in sight, then a panel takes half of the height.
    store.dispatch({ type: "select", keys: ["s6"] });
    store.dispatch({ type: "pane/size", width: 600, height: 150 });
    expect(store.getState().scrollTop).toBe(7 * 32 - (150 - 28));
    // The panel closes: the row is still in sight and nothing jumps.
    store.dispatch({ type: "pane/size", width: 600, height: 300 });
    expect(store.getState().scrollTop).toBe(7 * 32 - (150 - 28));
    store.dispatch({ type: "scroll", top: 10 * 32 });
    store.dispatch({ type: "pane/size", width: 600, height: 150 });
    expect(store.getState().scrollTop).toBe(10 * 32);
  });
  it("comes back as it was after it was hidden: a hidden pane reports no size, and its rows do not move", () => {
    const store = many(20);
    store.dispatch({ type: "select", keys: ["s3"] });
    for (const top of [0, 40]) {
      store.dispatch({ type: "scroll", top });
      store.dispatch({ type: "pane/size", width: 0, height: 0 });
      expect(store.getState().scrollTop).toBe(top);
      store.dispatch({ type: "pane/size", width: 600, height: 300 });
      expect(store.getState().scrollTop).toBe(top);
      expect(store.getState().pane).toEqual({ width: 600, height: 300 });
    }
  });
  it("keeps the chosen row in sight also when it got lower while it was hidden", () => {
    const store = many(20);
    store.dispatch({ type: "select", keys: ["s6"] });
    store.dispatch({ type: "pane/size", width: 0, height: 0 });
    store.dispatch({ type: "pane/size", width: 600, height: 150 });
    expect(store.getState().scrollTop).toBe(7 * 32 - (150 - 28));
  });
  it("leaves the scroll alone without a chosen row", () => {
    const store = many(20);
    store.dispatch({ type: "pane/size", width: 600, height: 150 });
    expect(store.getState().scrollTop).toBe(0);
  });
});

describe("a signal keeps its colour", () => {
  const colors = (rows: readonly ViewRow[]): (string | number | undefined)[] => rows.flatMap((row) => (row.type === "group" ? colors(row.rows) : row.type === "signal" ? [row.path, row.color] : []));
  const now = (store: ReturnType<typeof ready>) => colors(store.getState().edits.present.rows);
  it("wherever it goes in the list, and when others leave or come", () => {
    const store = ready([sig("a"), sig("b"), sig("c")]);
    expect(now(store)).toEqual(["a", 1, "b", 2, "c", 3]);
    store.dispatch({ type: "rows/move", keys: ["c"], delta: -1 });
    expect(now(store)).toEqual(["a", 1, "c", 3, "b", 2]);
    store.dispatch({ type: "rows/remove", keys: ["a"] });
    expect(now(store)).toEqual(["c", 3, "b", 2]);
    // A new row takes a colour that no other row has, as long as there is one.
    store.dispatch({ type: "rows/add", rows: [sig("d"), sig("e")], after: "c" });
    expect(now(store)).toEqual(["c", 3, "d", 1, "e", 4, "b", 2]);
  });
  it("a saved view without colours gets them once, in its order and in its groups; a chosen colour stays", () => {
    const store = ready([]);
    store.dispatch({ type: "rows/replace", record: false, rows: [sig("a"), { type: "group", name: "g", collapsed: true, rows: [sig("b"), sig("c", { color: 7 })] }, ...Array.from({ length: 8 }, (_, i) => sig(`s${i}`))] });
    expect(now(store)).toEqual(["a", 1, "b", 2, "c", 7, "s0", 3, "s1", 4, "s2", 5, "s3", 6, "s4", 8, "s5", 1, "s6", 2, "s7", 3]);
  });
  it("the default colour is the one of its place, given once", () => {
    const store = ready([sig("a"), sig("b"), sig("c")]);
    store.dispatch({ type: "rows/color", keys: ["b"], color: 6 });
    store.dispatch({ type: "rows/color", keys: ["b"], color: undefined });
    expect(now(store)).toEqual(["a", 1, "b", 2, "c", 3]);
  });
});

describe("W3b-1 state: rows, selection, moves", () => {
  it("add skips rows already shown, inserts after a row and selects what came in", () => {
    const store = ready([sig("a"), sig("b"), sig("c")]);
    store.dispatch({ type: "rows/add", rows: [sig("b"), sig("d"), sig("e")], after: "a" });
    expect(paths(store.getState().edits.present.rows)).toEqual(["a", "d", "e", "b", "c"]);
    expect(store.getState().selection).toEqual(["d", "e"]);
    const before = store.getState();
    store.dispatch({ type: "rows/add", rows: [sig("a")] });
    expect(store.getState()).toBe(before);
  });

  it("remove selects the neighbour; move moves a block; the keys of rows with ranges are their identity", () => {
    const store = ready([sig("t.a"), sig("t.bus", { key: "t.bus [7:0]" }), sig("t.c"), sig("t.d")]);
    expect(rowKeyOf(store.getState().edits.present.rows[1]!)).toBe("t.bus [7:0]");
    store.dispatch({ type: "select", keys: ["t.c", "t.d"] });
    store.dispatch({ type: "rows/move", keys: ["t.c", "t.d"], delta: -1 });
    expect(paths(store.getState().edits.present.rows)).toEqual(["t.a", "t.c", "t.d", "t.bus"]);
    store.dispatch({ type: "rows/move", keys: ["t.a"], delta: -1 });
    expect(paths(store.getState().edits.present.rows)).toEqual(["t.a", "t.c", "t.d", "t.bus"]);
    store.dispatch({ type: "rows/remove", keys: ["t.c", "t.d"] });
    expect(paths(store.getState().edits.present.rows)).toEqual(["t.a", "t.bus"]);
    expect(store.getState().selection).toEqual(["t.bus [7:0]"]);
    expect(moveBlock([sig("x"), sig("y")], new Set(["y"]), 1)).toBeNull();
  });

  it("selection only holds rows that exist; colour and radix apply to the whole selection", () => {
    const store = ready([sig("a"), sig("b"), sig("c")]);
    store.dispatch({ type: "select", keys: ["a", "zz", "c"] });
    expect(store.getState().selection).toEqual(["a", "c"]);
    store.dispatch({ type: "rows/color", keys: store.getState().selection, color: 4 });
    store.dispatch({ type: "rows/radix", keys: store.getState().selection, radix: "oct" });
    expect(store.getState().edits.present.rows).toEqual([sig("a", { color: 4, radix: "oct" }), sig("b", { color: 2 }), sig("c", { color: 4, radix: "oct" })]);
    store.dispatch({ type: "rows/color", keys: ["a"], color: undefined });
    expect(store.getState().edits.present.rows[0]).toEqual(sig("a", { color: 1, radix: "oct" }));
  });

  it("groups and dividers flatten in order; a collapsed group shows its header only", () => {
    const rows: ViewRow[] = [sig("a"), { type: "group", name: "G", collapsed: false, rows: [sig("b"), sig("c")] }, { type: "divider", label: "Out" }, { type: "group", name: "H", collapsed: true, rows: [sig("d")] }];
    expect(flatRows(rows).map((r) => r.key)).toEqual(["a", "group:G", "b", "c", "divider:Out", "group:H"]);
    expect(shownCount(rows)).toBe(4);
  });
});

describe("W3b-1 state: view, cursor, layout, scroll", () => {
  it("zoom about the cursor, fit, region, history of views (Backspace) and the clamp", () => {
    const store = ready([sig("a")], 1000);
    const fit = store.getState().view;
    expect(fit.from).toBeCloseTo(-20);
    expect(fit.to).toBeCloseTo(1020);
    store.dispatch({ type: "view/zoom", factor: 0.5 });
    const zoomed = store.getState().view;
    expect(zoomed.to - zoomed.from).toBeCloseTo((fit.to - fit.from) / 2);
    expect(zoomed.from).toBeLessThanOrEqual(10);
    expect(zoomed.to).toBeGreaterThanOrEqual(10);
    store.dispatch({ type: "view/back" });
    expect(store.getState().view).toEqual(fit);
    store.dispatch({ type: "view/forward" });
    expect(store.getState().view).toEqual(zoomed);
    store.dispatch({ type: "view/region", t0: 100, t1: 300 });
    expect(store.getState().view.from).toBeCloseTo(100);
    expect(store.getState().view.to).toBeCloseTo(300);
    store.dispatch({ type: "view/fit" });
    expect(store.getState().view).toEqual(fit);
    store.dispatch({ type: "view/edge", edge: "end" });
    expect(store.getState().view.to).toBeLessThanOrEqual(1000 * 1.05 + 1e-6);
  });

  it("cursor set rounds to a tick, reveals the time and keeps two cursors apart; snap toggles", () => {
    const store = ready([sig("a")], 1000);
    store.dispatch({ type: "view/region", t0: 0, t1: 100 });
    store.dispatch({ type: "cursor/set", time: 640.4, reveal: true });
    expect(store.getState().cursors.a).toBe(640);
    expect(store.getState().view.to).toBeGreaterThanOrEqual(640);
    store.dispatch({ type: "cursor/set", time: 700, which: "b" });
    expect(store.getState().cursors).toMatchObject({ a: 640, b: 700, active: "b" });
    store.dispatch({ type: "cursor/set", time: null, which: "b" });
    expect(store.getState().cursors).toMatchObject({ b: null, active: "a" });
    store.dispatch({ type: "cursor/snap" });
    expect(store.getState().cursors.snap).toBe(false);
  });

  it("layout widths stay inside their limits; scrolling stays inside the rows", () => {
    const store = ready(Array.from({ length: 50 }, (_, i) => sig(`s${i}`)));
    store.dispatch({ type: "layout", nameWidth: 9999, valueWidth: 1 });
    expect(store.getState().layout).toEqual({ nameWidth: NAME_WIDTH.max, valueWidth: VALUE_WIDTH.min });
    store.dispatch({ type: "scroll", top: 99999 });
    expect(store.getState().scrollTop).toBe(50 * 32 - (300 - 28));
    store.dispatch({ type: "scroll", top: -5 });
    expect(store.getState().scrollTop).toBe(0);
    store.dispatch({ type: "scroll/reveal", index: 30 });
    expect(store.getState().scrollTop).toBe(31 * 32 - (300 - 28));
    store.dispatch({ type: "ext/digital/nothing", payload: 1 } as never);
    expect(store.getState().scrollTop).toBe(31 * 32 - (300 - 28));
  });

  it("the persisted shape holds rows, viewport, cursors, markers and layout as decimal text", () => {
    const store = ready([sig("a")], 1000);
    store.dispatch({ type: "markers/set", markers: [{ name: "m", time: 20 }] });
    const view = toViewState(store.getState(), { key: "wave.vcd", timescale: "1ps", fingerprint: "00000000" });
    expect(view).toMatchObject({ format: "wafersmith.waveform-view", version: 1, kind: "digital", rows: [{ type: "signal", path: "a" }], cursors: { a: "10", b: null, active: "a", snap: true }, markers: [{ name: "m", time: "20" }], layout: { nameWidth: 160, valueWidth: 96 } });
    expect(typeof view.viewport.from).toBe("string");
  });
});

describe("W3b-1 selectors: rows against a model, names, values", () => {
  const model = (text: string): DigitalModel => mustModel(parseText(text));

  it("rows resolve to declarations by key; a signal missing from the file is marked", () => {
    const m = model(VCD_2);
    const index = createDeclIndex(m);
    const views = buildRowViews(m, [sig("top.clk"), sig("top.count", { key: "top.count [3:0]" }), sig("top.gone")], index);
    expect(views.map((v) => [v.label, v.width, v.missing, v.color])).toEqual([["clk", 1, false, 1], ["count [3:0]", 4, false, 2], ["gone", 1, true, 3]]);
    expect(views[1]!.radix).toBe("hex");
    expect(views[0]!.radix).toBeUndefined();
    expect(rowValue(m, views[1]!, 7).text).toBe("0x1");
    expect(rowValue(m, views[1]!, -1).text).toBe("x");
    expect(rowValue(m, views[2]!, 7).text).toBe("");
  });

  it("values: x and z are never turned into 0, a bus shows its unknown nibbles", () => {
    const m = model(VCD_XZ);
    const views = buildRowViews(m, [sig("top.sig"), sig("top.bus", { key: "top.bus [3:0]" })], createDeclIndex(m));
    expect(rowValue(m, views[0]!, 5)).toEqual({ text: "x", unknown: true });
    expect(rowValue(m, views[0]!, 10)).toEqual({ text: "z", unknown: true });
    expect(rowValue(m, views[1]!, 5)).toEqual({ text: "0xx", unknown: true });
    expect(rowValue(m, views[1]!, 20)).toEqual({ text: "0x5", unknown: false });
  });

  it("names: a shared scope is a badge, rows from different scopes get the shortest unique suffix", () => {
    const text = `$timescale 1ns $end
$scope module top $end
$scope module a $end
$var wire 1 ! count $end
$upscope $end
$scope module b $end
$var wire 1 " count $end
$var wire 1 # other $end
$upscope $end
$upscope $end
$enddefinitions $end
#0
0!
0"
0#
#5
1!
1"
1#
`;
    const m = model(text);
    const views = buildRowViews(m, [sig("top.a.count"), sig("top.b.count"), sig("top.b.other")], createDeclIndex(m));
    const names = displayNames(views);
    expect(names.badge).toBe("top");
    expect(names.labels).toEqual(["a.count", "b.count", "other"]);
    const single = displayNames(buildRowViews(m, [sig("top.a.count")], createDeclIndex(m)));
    expect(single).toEqual({ badge: "top.a", labels: ["count"] });
  });

  it("the readout lists selected rows first, then the displayed order, at most four", () => {
    const m = model(VCD_2);
    const views = buildRowViews(m, [sig("top.clk"), sig("top.count", { key: "top.count [3:0]" })], createDeclIndex(m));
    const labels = views.map((v) => v.label);
    const both = readoutPairs(views, labels, new Set(["top.count [3:0]"]), (v) => rowValue(m, v, 5).text);
    expect(both).toEqual({ pairs: [{ label: "count [3:0]", value: "0x1" }, { label: "clk", value: "1" }], more: 0 });
    const many = Array.from({ length: 7 }, (_, i) => ({ ...views[0]!, key: `k${i}`, label: `n${i}` }));
    const capped = readoutPairs(many, many.map((v) => v.label), new Set(), () => "0");
    expect(capped.pairs.length).toBe(4);
    expect(capped.more).toBe(3);
  });
});
