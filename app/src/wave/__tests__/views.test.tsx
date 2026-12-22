// @vitest-environment jsdom
// Review findings viewer-3, viewer-4 and viewer-5: Revert view, the key a run's saved view is stored under, and Save view
// over a file that a newer version wrote.
import { afterEach, describe, expect, it } from "vitest";
import { act, createRef } from "react";
import type { Job } from "../../types";
import { analogKey } from "../integration/analog";
import { analogRunProps, runViewKey } from "../integration/projectStore";
import { createViewPersistence, type ViewFileStore } from "../integration/persistence";
import type { WaveHandle } from "../integration/useDigitalIntegration";
import { VIEW_FORMAT, VIEW_VERSION, type WaveViewState } from "../model/types";
import { viewFilePath, type DataIdentity } from "../state/persist";
import { mountDocument, until, VCD_2, type Mounted } from "./doc-support";

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; localStorage.clear(); document.body.replaceChildren(); });

function files(initial: Record<string, string> = {}): ViewFileStore & { kept: Record<string, string>; writes: string[] } {
  const kept = { ...initial };
  const writes: string[] = [];
  return { kept, writes, read: async (path) => kept[path] ?? null, write: async (path, text) => { writes.push(path); kept[path] = text; } };
}

const DATA: DataIdentity = { kind: "digital", timescale: "1 ns", names: new Set(["top.clk"]) };
const state = (key: string, nameWidth = 200): WaveViewState => ({
  format: VIEW_FORMAT, version: VIEW_VERSION, kind: "digital", key, timescale: "1 ns", fingerprint: "00000000",
  rows: [{ type: "signal", path: "top.clk" }], viewport: { from: "0", to: "20" }, cursors: { a: null, b: null, active: "a", snap: true },
  markers: [], layout: { nameWidth, valueWidth: 96 },
});

describe("viewer-5 a view file of a newer version is never overwritten", () => {
  const key = "build/waves.vcd";
  const newer = `${JSON.stringify({ format: VIEW_FORMAT, version: VIEW_VERSION + 1, kind: "digital", extra: true })}\n`;

  it("viewer-5: Save view is refused with the reason and the file stays as it was", async () => {
    const store = files({ [viewFilePath(key)]: newer });
    const view = createViewPersistence({ key, project: "p", files: store });
    expect((await view.open(DATA)).chip).toBe("rejected");
    const result = await view.save(state(key));
    expect(result).toEqual({ ok: false, message: "Could not save the view. A newer version wrote the saved view. The file was not changed." });
    expect(store.writes).toEqual([]);
    expect(store.kept[viewFilePath(key)]).toBe(newer);
  });

  it("viewer-5: also when the newer file arrived after the view was opened; an unusable file is still replaced on Save", async () => {
    const store = files();
    const view = createViewPersistence({ key, project: "p", files: store });
    await view.open(DATA);
    store.kept[viewFilePath(key)] = newer;
    expect((await view.save(state(key))).ok).toBe(false);
    store.kept[viewFilePath(key)] = "{ not a view";
    expect((await view.save(state(key))).ok).toBe(true);
    expect(JSON.parse(store.kept[viewFilePath(key)]!).version).toBe(VIEW_VERSION);
  });
});

describe("viewer-4 each testbench has its own view of a run's output", () => {
  const job = (benchId: string | null, kind: Job["kind"] = "simulation") => ({ id: "sim-1", kind, benchId, artifacts: [] });
  const path = ".wafersmith/runs/sim-1/build/waves.vcd";

  it("viewer-4: the keys of two benches differ, a run that recorded no bench keeps the old key", () => {
    expect(runViewKey(job(null), path)).toBe("build/waves.vcd");
    expect(runViewKey(job("counter_tb"), path)).toBe("build/waves.vcd@counter_tb");
    expect(runViewKey(job("pwm_tb"), path)).toBe("build/waves.vcd@pwm_tb");
    expect(runViewKey(job("bench.spice", "post_layout_simulation"), path)).toBe("build/waves.vcd#postlayout@bench.spice");
    const analog = analogRunProps(job("analog/rc_tb.spice", "analog_simulation"), ".wafersmith/runs/sim-1/waveforms.csv");
    expect(analog.bench).toBe("analog/rc_tb.spice");
    expect(analogKey(analog.viewPath, analog.analysis, "time", analog.bench)).toBe("waveforms.csv#tran@analog/rc_tb.spice");
    expect(analogKey(analog.viewPath, analog.analysis, "time")).toBe("waveforms.csv#tran");
    expect(analogKey("data.csv", null, "time", null)).toBe("data.csv");
  });

  it("viewer-4: a view saved before the bench was in the key is still read, and Save writes the bench's own file", async () => {
    const former = "build/waves.vcd", key = "build/waves.vcd@counter_tb";
    const old = `${JSON.stringify(state(former, 222))}\n`;
    const store = files({ [viewFilePath(former)]: old });
    const view = createViewPersistence({ key, formerKey: former, project: "p", files: store });
    const opened = await view.open(DATA);
    expect(opened.state?.layout.nameWidth).toBe(222);
    expect((await view.save(state(key, 300))).ok).toBe(true);
    expect(store.writes).toEqual([viewFilePath(key)]);
    expect(store.kept[viewFilePath(former)]).toBe(old);
    // From now on the bench reads its own file; the other bench still gets the old one, never this one.
    expect((await createViewPersistence({ key, formerKey: former, project: "q", files: store }).open(DATA)).state?.layout.nameWidth).toBe(300);
    expect((await createViewPersistence({ key: "build/waves.vcd@pwm_tb", formerKey: former, project: "q", files: store }).open(DATA)).state?.layout.nameWidth).toBe(222);
  });
});

describe("viewer-3 Revert view without a saved file restores the whole default view", () => {
  it("viewer-3: markers, both cursors, snapping and the column widths go back to what the trace opened with", async () => {
    const ref = createRef<WaveHandle>();
    const m = (mounted = await mountDocument({ source: VCD_2, sourceName: "run.vcd", project: "p-revert", viewStore: files(), ref }, { wait: () => ref.current?.getState() !== null && ref.current !== null }));
    await until(() => ref.current!.getState() !== null);
    const before = ref.current!.getState()!;
    await act(async () => {
      m.store.dispatch({ type: "markers/set", markers: [{ name: "M1", time: 20 }] });
      m.store.dispatch({ type: "cursor/set", which: "a", time: 20 });
      m.store.dispatch({ type: "cursor/set", which: "b", time: 10 });
      m.store.dispatch({ type: "cursor/snap", on: false });
      m.store.dispatch({ type: "layout", nameWidth: 300, valueWidth: 150 });
      m.store.dispatch({ type: "rows/remove", keys: ["top.clk"] });
    });
    await act(async () => { ref.current!.runCommand("view.revert"); await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(m.host.textContent).toContain("Default view restored");
    expect(m.store.getState().markers).toEqual([]);
    expect(m.store.getState().cursors).toMatchObject({ b: null, active: "a", snap: true });
    const after = ref.current!.getState()!;
    expect({ rows: after.rows, cursors: after.cursors, markers: after.markers, layout: after.layout, viewport: after.viewport })
      .toEqual({ rows: before.rows, cursors: before.cursors, markers: before.markers, layout: before.layout, viewport: before.viewport });
    expect(localStorage.length === 0 || !Object.values({ ...localStorage }).join("").includes("M1")).toBe(true);
  });
});

describe("a view of the same test with another simulator", () => {
  // Verilator writes an outer scope TOP round the test, Icarus does not.
  const VERILATOR = VCD_2.replace("$scope module top $end", "$scope module TOP $end\n$scope module top $end").replace("$upscope $end", "$upscope $end\n$upscope $end");
  const saved = (rows: WaveViewState["rows"]) => files({ [viewFilePath("run.vcd")]: `${JSON.stringify({ ...state("run.vcd"), timescale: "1ns", rows })}\n` });
  const open = async (source: string, viewStore: ViewFileStore) => {
    const ref = createRef<WaveHandle>();
    const m = (mounted = await mountDocument({ source, sourceName: "run.vcd", project: "p-other", viewStore, ref }));
    await until(() => (ref.current?.getState() ?? null) !== null && m.store.getState().layout.nameWidth === 200);
    return { m, ref };
  };
  const rowsOf = (m: Mounted) => [...m.host.querySelectorAll<HTMLElement>(".wave-row")].map((row) => [row.dataset.row, row.querySelector(".wave-row-name")!.textContent, row.classList.contains("is-missing")]);

  it("fits both ways, and the names that were saved stay as they were", async () => {
    const { m, ref } = await open(VCD_2, saved([{ type: "signal", path: "TOP.top.count", key: "TOP.top.count [3:0]", radix: "udec" }, { type: "signal", path: "TOP.top.clk" }]));
    expect(rowsOf(m)).toEqual([["top.count [3:0]", "count [3:0]", false], ["top.clk", "clk", false]]);
    expect(m.host.textContent).not.toContain("Saved view does not match this file");
    expect(ref.current!.getState()!.rows.map((row) => row.type === "signal" && row.path)).toEqual(["TOP.top.count", "TOP.top.clk"]);
    await m.unmount();
    const back = await open(VERILATOR, saved([{ type: "signal", path: "TOP.top.clk", key: "top.clk" }, { type: "signal", path: "top.count" }]));
    expect(rowsOf(back.m)).toEqual([["TOP.top.clk", "clk", false], ["TOP.top.count [3:0]", "count [3:0]", false]]);
  });
  it("shows no signal twice when the view holds both names", async () => {
    const { m } = await open(VCD_2, saved([{ type: "signal", path: "TOP.top.clk" }, { type: "signal", path: "top.clk" }]));
    expect(rowsOf(m).map(([key, , missing]) => [key, missing])).toEqual([["TOP.top.clk", true], ["top.clk", false]]);
  });
});

describe("PER-01 the traces are on screen while the saved view is still being read", () => {
  /** A project with no saved view whose read ends only when `answer` is called. */
  const slow = () => {
    let answer = (): void => undefined;
    const held = new Promise<void>((resolve) => { answer = resolve; });
    const store: ViewFileStore = { read: async () => { await held; return null; }, write: async () => undefined };
    return { store, answer: async () => { await act(async () => { answer(); await held; }); } };
  };
  const open = async () => {
    const { store, answer } = slow();
    const ref = createRef<WaveHandle>();
    const m = await mountDocument({ source: VCD_2, sourceName: "run.vcd", project: "p-slow", viewStore: store, ref });
    mounted = m;
    return { m, ref, answer };
  };
  /** Closing the document stores what is pending. */
  const remembered = async (m: Mounted) => { await m.unmount(); mounted = null; return Object.values({ ...localStorage }).join(""); };

  it("what is changed before the read ends is remembered", async () => {
    const { m, ref, answer } = await open();
    await act(async () => { m.store.dispatch({ type: "markers/set", markers: [{ name: "M1", time: 20 }] }); });
    await answer();
    await until(() => ref.current!.getState() !== null);
    expect(await remembered(m)).toContain("M1");
  });

  it("nothing is remembered when nothing was changed", async () => {
    const { m, ref, answer } = await open();
    await answer();
    await until(() => ref.current!.getState() !== null);
    expect(await remembered(m)).toBe("");
  });
});
