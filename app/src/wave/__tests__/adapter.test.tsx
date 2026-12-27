// @vitest-environment jsdom
/** W6-A6 (docs/WAVEFORM_V2.md INT-03), and the component halves of W6-A4 (persistence) and W6-A7 (focus, follow, GTKWave). */
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ViewFileStore } from "../integration/persistence";
import type { WaveHandle } from "../integration/useDigitalIntegration";
import { createWaveStore } from "../state/store";
import { viewFilePath } from "../state/persist";
import { WaveDocument } from "../ui/WaveDocument";
import { S } from "../ui/strings";
import { VCD_2, mountDocument, press, until, type Mounted } from "./doc-support";

const SMALL = { doc: { w: 360, h: 240 }, pane: { w: 120, h: 150 } };
let mounted: Mounted | null = null;

beforeEach(() => {
  window.localStorage.clear();
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) => done(new Blob(["png"], { type: "image/png" })));
});
afterEach(async () => { await mounted?.unmount(); mounted = null; vi.restoreAllMocks(); });

const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const settle = (ms = 0) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const paths = (handle: WaveHandle) => handle.getState()!.rows.map((row) => (row.type === "signal" ? row.path : row.type === "group" ? row.name : row.label));
const byText = (host: ParentNode, selector: string, text: string) => [...host.querySelectorAll<HTMLElement>(selector)].find((el) => el.textContent!.startsWith(text))!;

describe("W6-A6 the document adapter", () => {
  it("W6-A6 a stub host at 360 x 240 calls every method of the handle", async () => {
    const ref = createRef<WaveHandle>(), status = vi.fn(), changes = vi.fn();
    const tools = document.createElement("div");
    document.body.append(tools);
    mounted = await mountDocument({ source: VCD_2, ref, onStatus: status, onViewChange: changes, toolsHost: tools }, { sizes: SMALL });
    await until(() => ref.current?.getState() != null);
    const handle = () => ref.current!;
    await until(() => status.mock.calls.length > 0);
    expect(status).toHaveBeenLastCalledWith({ title: "waveform.vcd", subtitle: "20 ns" });
    expect(tools.querySelector(".wave-toolbar")).not.toBeNull();

    const state = handle().getState()!;
    expect(state).toMatchObject({ kind: "digital", timescale: "1ns", key: "waveform.vcd" });
    expect(JSON.parse(JSON.stringify(state))).toEqual(state);
    await act(async () => { expect(handle().setState({ ...state, viewport: { from: "0", to: "10" }, markers: [{ name: "m", time: "5" }] })).toBe(true); });
    expect(handle().getViewport()).toEqual({ from: "0", to: "10" });
    expect(handle().getState()!.markers).toEqual([{ name: "m", time: "5" }]);
    expect(handle().setState({ format: "junk" })).toBe(false);
    expect(handle().setState({ ...state, timescale: "1ps" })).toBe(false);

    const seen = vi.fn();
    const stop = handle().onViewChange(seen);
    await act(async () => handle().setViewport({ from: "5", to: "15" }));
    expect(seen.mock.lastCall![0].viewport).toEqual({ from: "5", to: "15" });
    expect(changes.mock.lastCall![0].viewport).toEqual({ from: "5", to: "15" });
    stop();
    seen.mockClear();
    await act(async () => handle().setViewport({ from: "9", to: "1" }));
    expect(handle().getViewport()).toEqual({ from: "5", to: "15" });
    expect(seen).not.toHaveBeenCalled();

    await act(async () => handle().focus());
    expect(document.activeElement?.getAttribute("role")).toBe("slider");

    await act(async () => mounted!.store.dispatch({ type: "rows/replace", rows: [] }));
    await act(async () => { expect(handle().addSignals(["top.count", "top.nope", "top.clk"])).toEqual(["top.nope"]); });
    expect(paths(handle())).toEqual(["top.count", "top.clk"]);

    const commands = handle().commands();
    expect(commands.find((c) => c.id === "time.fit")).toMatchObject({ title: "Fit", enabled: true, key: expect.any(String) });
    expect(commands.find((c) => c.id === "view.save")).toMatchObject({ enabled: false, reason: S.view.noProject });
    expect(commands.map((c) => c.id)).toEqual(expect.arrayContaining(["export.image", "export.csv", "export.copyValues", "view.revert"]));
    await act(async () => { expect(handle().runCommand("time.fit")).toBe(true); });
    expect(handle().runCommand("view.save")).toBe(false);
    expect(handle().runCommand("no.such")).toBe(false);

    const csv = handle().exportCsv("all");
    expect(csv.ok && csv.parts.join("").split("\n")[0]).toBe("time_ns,top.count [3:0],top.clk");
    // The export draws into canvases of its own: any 2d call is accepted here (the layout is asserted in export.test.ts).
    const anyContext = new Proxy({} as Record<string | symbol, unknown>, { get: (target, key) => (key in target ? target[key] : key === "measureText" ? () => ({ width: 7 }) : () => undefined) });
    const contexts = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => anyContext) as never);
    const png = await handle().exportImage();
    expect(png.type).toBe("image/png");
    contexts.mockRestore();

    // The (i) popover shows the minimal run header and Show raw output when the host offers it.
    await click(tools.querySelector(`[aria-label="${S.helpLabel}"]`)!);
    const header = document.querySelector(".wave-header")!.textContent!;
    for (const text of ["waveform.vcd", "20 ns", "1 ns", "2 declared, 2 shown, 0 aliased", S.header.changes]) expect(header).toContain(text);
    tools.remove();
  });

  it("W6-A6 getViewport and setViewport keep two documents on one time axis", async () => {
    const first = createRef<WaveHandle>(), second = createRef<WaveHandle>();
    mounted = await mountDocument({ source: VCD_2, ref: first }, { sizes: SMALL });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(<WaveDocument source={VCD_2} ref={second} env={{ engine: { inline: true }, store: createWaveStore("digital") }} />));
    await until(() => first.current?.getState() != null && second.current?.getState() != null);
    const stopA = first.current!.onViewChange((view) => second.current!.setViewport(view.viewport));
    const stopB = second.current!.onViewChange((view) => first.current!.setViewport(view.viewport));
    await act(async () => { first.current!.runCommand("time.zoomIn"); });
    // One time axis: equal to the viewer's own tolerance (a range is not set again for a difference of 1e-12 of its span).
    const edges = (handle: WaveHandle) => { const view = handle.getViewport()!; return [Number(view.from), Number(view.to)]; };
    expect(edges(second.current!)[0]).toBeCloseTo(edges(first.current!)[0]!, 9);
    expect(edges(second.current!)[1]).toBeCloseTo(edges(first.current!)[1]!, 9);
    expect(edges(first.current!)[1]! - edges(first.current!)[0]!).toBeLessThan(20);
    await act(async () => second.current!.setViewport({ from: "2", to: "12" }));
    expect(first.current!.getViewport()).toEqual({ from: "2", to: "12" });
    stopA(); stopB();
    await act(async () => root.unmount());
    host.remove();
  });

  it("W6-A6 a hidden document releases its canvases and Esc bubbles when nothing is left to cancel", async () => {
    mounted = await mountDocument({ source: VCD_2 }, { sizes: SMALL });
    const canvases = () => [...mounted!.host.querySelectorAll("canvas")];
    await until(() => canvases().some((c) => c.width > 0));
    await mounted.rerender({ hidden: true });
    await act(async () => mounted!.frames.flush());
    expect(canvases().map((c) => c.width * c.height)).toEqual(canvases().map(() => 0));
    await mounted.rerender({ hidden: false });
    await act(async () => mounted!.frames.flush());
    expect(canvases().some((c) => c.width > 0)).toBe(true);

    const shell = vi.fn();
    document.body.addEventListener("keydown", shell);
    await act(async () => mounted!.store.dispatch({ type: "select", keys: [mounted!.store.getState().edits.present.rows.map((r) => (r.type === "signal" ? r.key ?? r.path : ""))[0]!] }));
    const slider = mounted.host.querySelector('[role="slider"]')!;
    const first = await press(slider, "Escape");
    expect(first.defaultPrevented).toBe(true);
    const second = await press(slider, "Escape");
    expect(second.defaultPrevented).toBe(false);
    expect(shell).toHaveBeenCalled();
    document.body.removeEventListener("keydown", shell);
  });
});

function disk(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  const files: ViewFileStore = { read: async (path) => map.get(path) ?? null, write: async (path, text) => { map.set(path, text); } };
  return { files, map };
}
const SRC = { url: "", name: "wave.vcd", key: "sim/wave.vcd" };

describe("W6-A4 saved views in the document", () => {
  it("W6-A4 Save view writes the project file and a reopened document restores it", async () => {
    const { files, map } = disk(), ref = createRef<WaveHandle>();
    const props = { source: VCD_2, sourceName: "wave.vcd", project: "p", viewStore: files, ref };
    mounted = await mountDocument(props);
    await until(() => ref.current?.getState() != null);
    await act(async () => { ref.current!.setViewport({ from: "5", to: "15" }); mounted!.store.dispatch({ type: "markers/set", markers: [{ name: "edge", time: 10 }] }); });
    await click(byText(mounted.host, "button", S.view.save));
    await until(() => map.size === 1);
    const path = viewFilePath("wave.vcd");
    expect([...map.keys()]).toEqual([path]);
    await mounted.unmount();
    window.localStorage.clear();
    const again = createRef<WaveHandle>();
    mounted = await mountDocument({ ...props, ref: again });
    await until(() => again.current?.getState()?.viewport.to === "15");
    expect(again.current!.getState()!.markers).toEqual([{ name: "edge", time: "10" }]);
    expect(mounted.host.querySelector("[data-chip]")).toBeNull();
  });

  it("W6-A4 session memory restores without a save, and a teammate's changed view file wins over it", async () => {
    const { files, map } = disk(), ref = createRef<WaveHandle>();
    const props = { source: VCD_2, sourceName: "wave.vcd", project: "p", viewStore: files, ref };
    mounted = await mountDocument(props);
    await until(() => ref.current?.getState() != null);
    await act(async () => ref.current!.setViewport({ from: "5", to: "15" }));
    await mounted.unmount();
    expect(map.size).toBe(0);
    const second = createRef<WaveHandle>();
    mounted = await mountDocument({ ...props, ref: second });
    await until(() => second.current?.getState()?.viewport.to === "15");
    const theirs = { ...second.current!.getState()!, viewport: { from: "1", to: "9" } };
    await mounted.unmount();
    map.set(viewFilePath("wave.vcd"), JSON.stringify(theirs));
    const third = createRef<WaveHandle>();
    mounted = await mountDocument({ ...props, ref: third });
    await until(() => mounted!.host.querySelector('[data-chip="updated"]') !== null);
    expect(third.current!.getViewport()).toEqual({ from: "1", to: "9" });
    expect(mounted.host.querySelector('[data-chip="updated"]')!.textContent).toBe("Saved view updated");
    // The word about the saved view stands in the status line and takes no row from the waves.
    expect(mounted.host.querySelector('[data-chip="updated"]')!.closest(".wave-statusbar")).not.toBeNull();
    expect(mounted.host.querySelector(".wave-notices")).toBeNull();
  });

  it("W6-A4 a re-run reloads in place: the window and rows stay, missing rows become ghost rows with a chip", async () => {
    const ref = createRef<WaveHandle>();
    mounted = await mountDocument({ source: VCD_2, sourceName: "wave.vcd", ref });
    await until(() => ref.current?.getState() != null);
    await act(async () => { ref.current!.setViewport({ from: "5", to: "15" }); mounted!.store.dispatch({ type: "markers/set", markers: [{ name: "edge", time: 10 }] }); });
    const before = paths(ref.current!);
    const rerun = VCD_2.replace("$var wire 4 \" count [3:0] $end", "$var wire 4 \" total [3:0] $end").replace("1!\nb0001", "0!\nb0111");
    await mounted.rerender({ source: rerun });
    await until(() => mounted!.host.querySelector('[data-chip="missing"]') !== null);
    expect(mounted.host.querySelector('[data-chip="missing"]')!.textContent).toContain("1 row missing");
    expect(mounted.host.querySelector('[data-chip="missing"]')!.textContent).toContain("top.count");
    expect(paths(ref.current!)).toEqual(before);
    expect(ref.current!.getViewport()).toEqual({ from: "5", to: "15" });
    expect(ref.current!.getState()!.markers).toEqual([{ name: "edge", time: "10" }]);
    expect(mounted.host.querySelector(".wave-row.is-missing")).not.toBeNull();
  });
});

describe("W6-A7 focus, follow and GTKWave in the document", () => {
  it("W6-A7 a focus request places the cursor, the window, the flag, the group and the banner once per id", async () => {
    const ref = createRef<WaveHandle>();
    const focus = { id: "f1", time: { value: "15", unit: "ns" as const }, flag: "Failure", rows: ["top.count"], banner: "Failed at 15 ns: count too high" };
    mounted = await mountDocument({ source: VCD_2, ref, focus });
    await until(() => mounted!.host.querySelector(".wave-banner") !== null);
    const state = ref.current!.getState()!;
    expect(state.cursors.a).toBe("15");
    expect(state.rows[0]).toMatchObject({ type: "group", name: "Failure at 15 ns", collapsed: false, rows: [{ path: "top.count" }] });
    // Five clock periods each side (the period is 10 ns), clamped to what the trace allows.
    const window = ref.current!.getViewport()!;
    expect(Number(window.from)).toBeLessThanOrEqual(15);
    expect(Number(window.to)).toBeGreaterThanOrEqual(15);
    expect(mounted.host.querySelector(".wave-banner")!.textContent).toContain("Failed at 15 ns: count too high");
    await act(async () => ref.current!.setViewport({ from: "0", to: "5" }));
    await mounted.rerender({ focus: { ...focus } });
    expect(ref.current!.getViewport()).toEqual({ from: "0", to: "5" });
    await mounted.rerender({ focus: { id: "f2", time: "end" } });
    await until(() => ref.current!.getState()!.cursors.a === "20");
    const next = ref.current!.getState()!;
    expect(next.rows.filter((row) => row.type === "group")).toHaveLength(1);
    expect(next.rows[0]).toMatchObject({ type: "group", name: "Failure at 20 ns" });
    expect(mounted.host.querySelector(".wave-banner")).toBeNull();
    // An aborted run without a time says where the trace ends, never a failure time (S-FAIL step 1).
    await mounted.rerender({ focus: { id: "f3", time: "end", banner: "Run stopped at {time}" } });
    await until(() => mounted!.host.querySelector(".wave-banner") !== null);
    expect(mounted.host.querySelector(".wave-banner")!.textContent).toContain("Run stopped at 20 ns");
  });

  it("W6-A7 follow selection probes once, 150 ms after the selection settles, and only when on", async () => {
    const probe = vi.fn();
    mounted = await mountDocument({ source: VCD_2, onProbe: probe });
    const rows = () => [...mounted!.host.querySelectorAll<HTMLElement>(".wave-row")];
    await click(rows()[0]!);
    await settle(200);
    expect(probe.mock.calls, "off: the click itself, and nothing after it").toEqual([["top.clk"]]);
    probe.mockClear();
    const toggle = mounted.host.querySelector('[data-tool="follow"]')!;
    await click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    await click(rows()[1]!);
    await settle(50);
    await click(rows()[0]!);
    await settle(100);
    expect(probe).not.toHaveBeenCalled();
    await settle(120);
    expect(probe.mock.calls).toEqual([["top.clk"]]);
  });

  it("W6-A7 Open in GTKWave shows state M7 with Set up tools when GTKWave is missing", async () => {
    const native = vi.fn(async () => "not-installed"), setup = vi.fn();
    mounted = await mountDocument({ source: VCD_2, onOpenNative: native, onSetupTools: setup });
    await click(mounted.host.querySelector(`[aria-label="${S.helpLabel}"]`)!);
    await click(document.querySelector('[data-tool="gtkwave"]')!);
    await until(() => mounted!.host.querySelector('[data-state="M7"]') !== null);
    const state = mounted.host.querySelector('[data-state="M7"]')!;
    expect(state.textContent).toContain("GTKWave is not installed");
    await click(byText(state, "button", "Set up tools"));
    expect(setup).toHaveBeenCalledTimes(1);
    await click(byText(mounted.host, "button", S.native.close));
    expect(mounted.host.querySelector('[role="slider"]')).not.toBeNull();
  });
});
