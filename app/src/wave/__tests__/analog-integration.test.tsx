// @vitest-environment jsdom
/**
 * W6 around the analog document (docs/WAVEFORM_V2.md PER-01, PER-02, EXP-03, INT-03, S-ANA step 6): a saved view keeps
 * lanes, hidden traces, the window and computed traces and comes back, the tran and ac results that share `waveforms.csv`
 * keep views of their own, a re-run names the traces that are gone, and the handle exports and adds traces.
 */
import { act, createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnalogIntegration, type AnalogWaveHandle } from "../integration/AnalogIntegration";
import type { ViewFileStore } from "../integration/persistence";
import { viewFilePath } from "../state/persist";
import { MEMORY_DEBOUNCE_MS } from "../state/session";
import { analogActions } from "../state/slices/analog";
import { openBudget } from "../worker/cache";
import { measureActions } from "../state/slices/analog-measure";
import { RC_AC, RC_PHASE, RC_TRAN, click, csv, cursors, dispatch, mountAnalog, until, type Mounted } from "./analog-doc-support";

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; });

function memoryFiles(): ViewFileStore & { written: Map<string, string> } {
  const written = new Map<string, string>();
  return { written, read: async (path) => written.get(path) ?? null, write: async (path, text) => { written.set(path, text); } };
}

async function mount(files: ViewFileStore, source = RC_TRAN, extra: Partial<Parameters<typeof AnalogIntegration>[0]> = {}) {
  const ref = createRef<AnalogWaveHandle>();
  const m = (mounted = await mountAnalog({ source, sourceName: "waveforms.csv" }, {
    component: (props) => <AnalogIntegration {...props} {...extra} project="p" viewStore={files} viewPath="waveforms.csv" ref={ref} />,
  }));
  await until(() => ref.current?.getState() !== null && ref.current?.getState() !== undefined);
  return { m, ref };
}
const save = async (m: Mounted) => { await click(m.host.querySelector('[data-command="view.save"]')!); };

describe("analog saved views", () => {
  it("W6-A4 saves lanes, hidden traces, the window and computed traces and restores them on reopening", async () => {
    const files = memoryFiles();
    const first = await mount(files);
    await dispatch(first.m, measureActions.addExpr({ name: "drop", expr: "v(in)-v(out)" }));
    await until(() => first.m.store.getState().analog.traces.some((t) => t.name === "drop"));
    await dispatch(first.m, analogActions.toggle("v(in)", false), analogActions.view({ from: 1e-4, to: 5e-4 }), analogActions.cursor("a", 2e-4));
    await save(first.m);
    const path = viewFilePath("waveforms.csv#tran");
    await until(() => files.written.has(path));
    const saved = JSON.parse(files.written.get(path)!) as { kind: string; hidden: string[]; viewport: { from: string; to: string }; exprs: { name: string }[]; rows: unknown[] };
    expect(saved).toMatchObject({ kind: "analog", hidden: ["v(in)"], exprs: [{ name: "drop" }], rows: [] });
    expect(Number(saved.viewport.from)).toBeCloseTo(1e-4, 12);
    await first.m.unmount();
    mounted = null;

    const again = await mount(files);
    const { analog, measure } = again.m.store.getState();
    expect(analog.edits.present.hidden).toEqual(["v(in)"]);
    expect(analog.zoom.present.x.from).toBe(Number(saved.viewport.from));
    expect(analog.zoom.present.x.to).toBe(Number(saved.viewport.to));
    expect(analog.cursors.a).toBe(2e-4);
    expect(measure.exprs.map((e) => e.name)).toEqual(["drop"]);
    expect(analog.edits.present.lanes.some((lane) => lane.traces.includes("drop"))).toBe(true);
    expect(again.m.host.querySelector("[data-chip]")).toBeNull();
  });

  describe("the curve that a measurement of the response takes", () => {
    const BOTH = csv("frequency_hz,mag(v(in)),mag(v(out))", Array.from({ length: 121 }, (_, i) => Math.pow(10, i / 20)).map((f) => [f, 1, 1 / Math.hypot(1, f / 1000)]));
    const bandwidth = async (m: Mounted) => {
      await dispatch(m, measureActions.open("response", "bandwidth"));
      return m.host.querySelector('.wave-measure tr[data-reading="bandwidth"] .wave-measure-value')!.textContent;
    };
    const chosen = (m: Mounted) => m.store.getState().analog.selected;

    it("is the output again after the result is opened a second time in the same window", async () => {
      const files = memoryFiles();
      const first = await mount(files, BOTH);
      expect(chosen(first.m)).toBe("mag(v(out))");
      const value = await bandwidth(first.m);
      expect(value).toMatch(/kHz|Hz/);
      await cursors(first.m, 100);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, MEMORY_DEBOUNCE_MS + 100)); });
      const kept = { ...window.localStorage };
      await first.m.unmount();
      mounted = null;
      for (const [key, text] of Object.entries(kept)) window.localStorage.setItem(key, String(text));
      const again = await mount(files, BOTH);
      expect(again.m.store.getState().analog.cursors.a).toBe(100);
      expect(chosen(again.m)).toBe("mag(v(out))");
      expect(await bandwidth(again.m)).toBe(value);
    });

    it("is the output with a saved view, and the first shown curve when the view hides it", async () => {
      const files = memoryFiles();
      const first = await mount(files, BOTH);
      const value = await bandwidth(first.m);
      await cursors(first.m, 100);
      await save(first.m);
      await until(() => files.written.size === 1);
      await first.m.unmount();
      mounted = null;
      const again = await mount(files, BOTH);
      expect(again.m.store.getState().analog.cursors.a).toBe(100);
      expect(chosen(again.m)).toBe("mag(v(out))");
      expect(await bandwidth(again.m)).toBe(value);
      await dispatch(again.m, analogActions.toggle("mag(v(out))", false));
      await save(again.m);
      await until(() => /"hidden":\s*\[\s*"mag\(v\(out\)\)"/.test([...files.written.values()][0]!));
      await again.m.unmount();
      mounted = null;
      const hidden = await mount(files, BOTH);
      expect(chosen(hidden.m)).toBe("mag(v(in))");
    });

    it("is the output again after Revert, where nothing is saved", async () => {
      const { m, ref } = await mount(memoryFiles(), BOTH);
      await dispatch(m, analogActions.select("mag(v(in))"), analogActions.cursor("a", 100));
      await act(async () => { ref.current!.runCommand("view.revert"); });
      await until(() => m.store.getState().analog.cursors.a !== 100);
      expect(chosen(m)).toBe("mag(v(out))");
    });
  });

  it("W6-A4 keys differ for tran and ac results that share waveforms.csv, and a project file is keyed by its path", async () => {
    const files = memoryFiles();
    const tran = await mount(files);
    await save(tran.m);
    await until(() => files.written.size === 1);
    await tran.m.unmount();
    mounted = null;
    const ac = await mount(files, RC_AC, { companions: [{ name: "phase.csv", source: RC_PHASE }] });
    expect(ac.m.store.getState().analog.edits.present.xScale).toBeDefined();
    await save(ac.m);
    await until(() => files.written.size === 2);
    expect([...files.written.keys()].sort()).toEqual([viewFilePath("waveforms.csv#ac"), viewFilePath("waveforms.csv#tran")].sort());
    await ac.m.unmount();
    mounted = null;
    const project = await mount(files, RC_TRAN, { analysis: null });
    await save(project.m);
    await until(() => files.written.size === 3);
    expect(files.written.has(viewFilePath("waveforms.csv"))).toBe(true);
  });

  it("W6-A4 a re-run reloads in place and names the trace that is gone", async () => {
    const files = memoryFiles();
    const { m, ref } = await mount(files);
    await dispatch(m, analogActions.view({ from: 2e-4, to: 6e-4 }));
    const shorter = RC_TRAN.split("\n").map((line) => line.split(",").filter((_, column) => column !== 1).join(",")).join("\n");
    await m.rerender({ source: shorter, sourceName: "waveforms.csv" });
    await until(() => m.host.querySelector('[data-chip="missing"]') !== null);
    expect(m.host.querySelector('[data-chip="missing"]')!.textContent).toContain("v(in)");
    // The word stands in the row of the tools: a row of its own would take the height from the curves.
    expect(m.host.querySelector('[data-chip="missing"]')!.closest(".wave-analog-files")).not.toBeNull();
    expect(m.host.querySelector(".wave-notices")).toBeNull();
    expect(Number(ref.current!.getViewport()!.from)).toBeCloseTo(2e-4, 12);
    expect(Number(ref.current!.getViewport()!.to)).toBeCloseTo(6e-4, 12);
  });

  it("W6-A6 the analog handle exports CSV of the view range, adds traces, restores a state and lists the file commands", async () => {
    const files = memoryFiles();
    const { m, ref } = await mount(files);
    const handle = ref.current!;
    await act(async () => { handle.setViewport({ from: "0.0001", to: "0.0003" }); });
    const result = await act(async () => handle.exportCsv("view"));
    const lines = result.ok ? result.parts.join("").trim().split(String.fromCharCode(10)) : [];
    // The header, then the samples of the window (10 us apart, so 20 or 21 of them).
    expect(lines[0]).toBe("time,v(in),v(out)");
    expect(lines.length === 21 || lines.length === 22).toBe(true);
    for (const x of lines.slice(1).map((line) => Number(line.split(",")[0]))) expect(x > 0.99e-4 && x < 3.01e-4).toBe(true);
    const state = handle.getState()!;
    await act(async () => { expect(handle.addSignals(["v(in)", "nope"])).toEqual(["nope"]); });
    await act(async () => { handle.setViewport({ from: "0", to: "0.001" }); });
    await act(async () => { expect(handle.setState(state)).toBe(true); });
    expect(m.store.getState().analog.zoom.present.x).toEqual({ from: Number(state.viewport.from), to: Number(state.viewport.to) });
    expect(handle.setState({ nonsense: true })).toBe(false);
    expect(handle.commands().map((c) => c.id)).toEqual(expect.arrayContaining(["view.save", "view.revert", "export.image", "export.csv", "export.copyValues"]));
    expect(handle.runCommand("analog.fit")).toBe(false);
  });
});

describe("data-4 an export holds no memory for the runs it overlays", () => {
  const candidate = (label: string, text: string) => ({ label, src: { text, name: label, key: label } });
  const exported = async (handle: AnalogWaveHandle): Promise<string> => {
    const result = await act(async () => handle.exportCsv("all"));
    return result.ok ? result.parts.join("") : "";
  };

  it("data-4: repeated CSV exports with an overlay run leave the budget of the next open where the first export left it", async () => {
    const runs = [candidate("ss.csv", RC_TRAN), candidate("ff.csv", RC_TRAN)];
    const { m, ref } = await mount(memoryFiles(), RC_TRAN, { overlayCandidates: runs });
    await dispatch(m, measureActions.setRuns(runs.map((run) => run.src.key)));
    await until(() => m.host.querySelectorAll('[data-run][data-status="ready"]').length === 2);
    const first = await exported(ref.current!);
    expect(first.split(/\r?\n/)[0]).toBe("run,x,trace,value");
    for (const run of runs) expect(first).toContain(`${run.label},0,`);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    const left = openBudget();
    for (let i = 0; i < 3; i++) expect(await exported(ref.current!)).toBe(first);
    expect(openBudget()).toBe(left);
  });

  it("names the open run as it is called on screen, and holds a run that writes its signals with capital letters", async () => {
    const runs = [candidate("drawing", RC_TRAN.replace("v(out)", "V(OUT)"))];
    const { m, ref } = await mount(memoryFiles(), RC_TRAN, { runName: "Circuit: ring.cir", overlayCandidates: runs });
    await dispatch(m, measureActions.setRuns(["drawing"]));
    await until(() => m.host.querySelectorAll('[data-run][data-status="ready"]').length === 1);
    const text = await exported(ref.current!);
    expect(text).toContain("Circuit: ring.cir,0,v(out),");
    expect(text).toContain("drawing,0,v(out),");
  });

  it("data-4: an export that fails on one run releases the runs it did read", async () => {
    const runs = [candidate("ss.csv", RC_TRAN), candidate("broken.csv", "not a waveform")];
    const { m, ref } = await mount(memoryFiles(), RC_TRAN, { overlayCandidates: runs });
    // The shown file is read and kept by the first export, before any run is chosen.
    await exported(ref.current!);
    await dispatch(m, measureActions.setRuns(runs.map((run) => run.src.key)));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });
    const left = openBudget();
    for (let i = 0; i < 2; i++) await act(async () => { await expect(ref.current!.exportCsv("all")).rejects.toThrow(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(openBudget()).toBe(left);
  });
});

describe("PER-01 the plot is on screen while the saved view is still being read", () => {
  it("what is changed before the read ends is remembered", async () => {
    let answer = (): void => undefined;
    const held = new Promise<void>((resolve) => { answer = resolve; });
    const files: ViewFileStore = { read: async () => { await held; return null; }, write: async () => undefined };
    const ref = createRef<AnalogWaveHandle>();
    const m = (mounted = await mountAnalog({ source: RC_TRAN, sourceName: "waveforms.csv" }, {
      component: (props) => <AnalogIntegration {...props} project="p" viewStore={files} viewPath="waveforms.csv" ref={ref} />,
    }));
    await dispatch(m, analogActions.toggle("v(in)", false));
    await act(async () => { answer(); await held; });
    await until(() => Object.values({ ...localStorage }).join("").includes('"hidden":["v(in)"]'));
  });

  /** An AC result whose phase file lands after the first draw, while the saved view is still being read. */
  const lateRead = async (before: (m: Mounted) => Promise<void>) => {
    let answer = (): void => undefined;
    const held = new Promise<void>((resolve) => { answer = resolve; });
    const files: ViewFileStore = { read: async () => { await held; return null; }, write: async () => undefined };
    const m = (mounted = await mountAnalog({ source: RC_AC, sourceName: "waveforms.csv" }, {
      component: (props) => <AnalogIntegration {...props} project="p" viewStore={files} viewPath="waveforms.csv" />,
    }));
    await before(m);
    await m.rerender({ source: RC_AC, sourceName: "waveforms.csv", companions: [{ name: "phase.csv", source: RC_PHASE }] });
    await until(() => m.store.getState().analog.traces.length === 2);
    await act(async () => { answer(); await held; });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, MEMORY_DEBOUNCE_MS + 300)); });
    return Object.values({ ...localStorage }).filter((value) => String(value).includes("viewport"));
  };

  it("a phase file that comes a moment later leaves no sign of missing rows, and one that never comes does", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const files = memoryFiles(), announced = { companions: [{ name: "phase.csv" }] };
      const first = await mount(files, RC_AC, { companions: [{ name: "phase.csv", source: RC_PHASE }] });
      await until(() => first.m.store.getState().analog.traces.length === 2);
      await save(first.m);
      await until(() => files.written.size === 1);
      await first.m.unmount();
      mounted = null;
      window.localStorage.clear();

      const { m } = await mount(files, RC_AC, announced);
      const sign = () => m.host.querySelector('[data-chip="missing"]');
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(m.store.getState().analog.traces).toHaveLength(1);
      expect(sign()).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(sign()!.textContent).toContain("1 row missing");
      // The sign goes as soon as the row is there.
      await dispatch(m, analogActions.ready({ ...m.store.getState().analog, traces: [...m.store.getState().analog.traces, { name: "phase_deg(v(out))", unit: "deg", role: "phase" }], keep: true }));
      expect(sign()).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it("an untouched view is not remembered because its phase file arrived during the read", async () => {
    expect(await lateRead(async () => undefined)).toEqual([]);
  });

  it("a change made before the phase file arrived is still remembered", async () => {
    const stored = await lateRead(async (m) => { await dispatch(m, analogActions.cursor("a", 1000)); });
    expect(stored).toHaveLength(1);
    expect(stored[0]).toContain('"a":"1000"');
  });
});
