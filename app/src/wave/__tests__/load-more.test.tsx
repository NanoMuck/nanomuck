// @vitest-environment jsdom
// Review findings viewer-1 and viewer-2: "Load more signals" (PRF-05) on a trace that was loaded as a subset. The whole
// flow runs through the document: the memory limit, Choose signals, the signal list, the second pass.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { flatRows } from "../state/selectors";
import { createWaveStore, type WaveStore } from "../state/store";
import { PROTOCOL } from "../worker/protocol";
import { VCD_2, click, mountDocument, until, type Mounted } from "./doc-support";
import { fakeFetch } from "./engine-support";
import { makeVcd, names } from "./tree-support";

const TEXT = makeVcd({ scopes: [{ name: "top", signals: ["clk", "rst", "a"], children: [{ name: "sub", signals: names("w", 200) }] }], steps: 3000 });
/** The window the engine always keeps back (8 MiB) and half a MiB for the model: all 203 signals do not fit, three do. */
const BUDGET = PROTOCOL.windowBytes + 512 * 1024;

let mounted: Mounted | null = null;
const errors: unknown[] = [];
const onError = (event: ErrorEvent) => { errors.push(event.error ?? event.message); event.preventDefault(); };
window.addEventListener("error", onError);

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  errors.length = 0;
  localStorage.clear();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

const button = (text: string) => [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text);
const shown = (store: WaveStore) => flatRows(store.getState().edits.present.rows).map((row) => row.key);
const sleep = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

/** The subset document: the whole file is over the memory budget, so the person chooses signals and loads those. */
async function loadSubset(project: string, fetched?: typeof fetch): Promise<Mounted> {
  const input = fetched ? { src: { url: "mem://big.vcd", key: "run-1", name: "big.vcd" } } : { source: TEXT, sourceName: "big.vcd" };
  const engine = { inline: true, budgetBytes: () => BUDGET, ...(fetched ? { fetch: fetched } : {}) };
  const m = await mountDocument({ ...input, project, env: { engine } }, { wait: false });
  await until(() => button("Choose signals") !== undefined, 8000);
  await click(button("Choose signals")!);
  await click(button("Load")!);
  await until(() => m.host.querySelector('[role="slider"]') !== null);
  await until(() => shown(m.store).length > 0);
  await sleep(20);
  return m;
}

/** Opens the signal list, asks for one signal that is not loaded and leaves the Load more button ready. */
async function askFor(m: Mounted, name: string): Promise<HTMLButtonElement> {
  if (!m.host.querySelector('[role="tree"]')) await click(m.host.querySelector('[data-tool="signals"]')!);
  const row = () => [...m.host.querySelectorAll<HTMLElement>('[role="treeitem"][data-decl]')].find((r) => r.querySelector(".wave-tree-name")?.textContent === name);
  await until(() => row() !== undefined);
  await act(async () => { row()!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })); });
  const more = m.host.querySelector<HTMLButtonElement>('[data-action="load-more"]')!;
  expect(more.textContent).toBe("Load 1 more signals");
  return more;
}

describe("Load more signals (PRF-05)", { timeout: 30_000 }, () => {
  it("viewer-1 the signal list stays open through the second pass and the document survives it", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const m = (mounted = await loadSubset("p-load-more-1"));
    expect(shown(m.store)).toEqual(["top.clk", "top.rst", "top.a"]);
    await click(await askFor(m, "w0"));
    await until(() => shown(m.store).includes("top.sub.w0"));
    await sleep(50);
    expect(errors).toEqual([]);
    expect(consoleError).not.toHaveBeenCalled();
    expect(m.host.querySelector(".wave-doc [role=\"slider\"]")).not.toBeNull();
    expect(m.host.querySelector('[role="tree"]')).not.toBeNull();
    // The list now offers the signal like any loaded one, and the values of the new model are on screen.
    expect(m.host.querySelectorAll('[role="treeitem"].is-unloaded').length).toBeGreaterThan(0);
    expect(shown(m.store)).toEqual(["top.clk", "top.rst", "top.a", "top.sub.w0"]);
  });

  it("viewer-1 a viewer that fails to draw stays inside its document, says so, and loads again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const store = createWaveStore("digital");
    let broken = true;
    const failing: WaveStore = { ...store, getState: () => { if (broken) throw new TypeError("Cannot draw this"); return store.getState(); } };
    const m = (mounted = await mountDocument({ source: VCD_2, sourceName: "run.vcd", env: { engine: { inline: true }, store: failing } }, { wait: false }));
    await until(() => button("Reload viewer") !== undefined);
    expect(m.host.querySelector('[role="alert"]')?.textContent).toContain("The waveform viewer stopped");
    expect(m.host.textContent).toContain("Cannot draw this");
    broken = false;
    await click(button("Reload viewer")!);
    await until(() => m.host.querySelector('[role="slider"]') !== null);
    expect(button("Reload viewer")).toBeUndefined();
  });

  it("viewer-2 the added signal and what was changed before and during the pass stay; the old view does not come back", async () => {
    const m = (mounted = await loadSubset("p-load-more-2"));
    // Changes old enough to be in session memory ...
    await act(async () => {
      m.store.dispatch({ type: "rows/remove", keys: ["top.a"] });
      m.store.dispatch({ type: "cursor/set", which: "a", time: 20 });
      m.store.dispatch({ type: "markers/set", markers: [{ name: "M1", time: 25 }] });
    });
    await sleep(1100);
    // ... one made within the last second, and one made while the file is read again.
    await act(async () => { m.store.dispatch({ type: "cursor/set", which: "b", time: 35 }); });
    const more = await askFor(m, "w0");
    await act(async () => { more.click(); m.store.dispatch({ type: "cursor/set", which: "a", time: 45 }); });
    await until(() => shown(m.store).includes("top.sub.w0"));
    await sleep(1200);
    expect(shown(m.store)).toEqual(["top.clk", "top.rst", "top.sub.w0"]);
    expect(m.store.getState().cursors).toMatchObject({ a: 45, b: 35 });
    expect(m.store.getState().markers).toEqual([{ name: "M1", time: 25 }]);
    // The change is still an edit that can be undone, and session memory has the view with the added signal.
    const kept = Object.keys(localStorage).map((key) => localStorage.getItem(key) ?? "").join("\n");
    expect(kept).toContain("top.sub.w0");
    await act(async () => { m.store.dispatch({ type: "history/undo" }); });
    expect(shown(m.store)).toEqual(["top.clk", "top.rst"]);
  });

  it("viewer-2 a second Load more while the first pass is still reading adds what both asked for", async () => {
    const bytes = new TextEncoder().encode(TEXT);
    const whole = fakeFetch(bytes), stalled = fakeFetch(bytes, { stall: true });
    let hold = false;
    const m = (mounted = await loadSubset("p-load-more-3", ((input, init) => (hold ? stalled : whole).fetch(input, init)) as typeof fetch));
    hold = true;
    await click(await askFor(m, "w0"));
    await until(() => stalled.reads > 0);
    expect(shown(m.store)).toEqual(["top.clk", "top.rst", "top.a"]);
    hold = false;
    await click(await askFor(m, "w1"));
    await until(() => shown(m.store).includes("top.sub.w1"));
    await sleep(50);
    expect(shown(m.store)).toEqual(["top.clk", "top.rst", "top.a", "top.sub.w0", "top.sub.w1"]);
    // Both are loaded now, not only listed: a third request keeps them in the next pass.
    await click(await askFor(m, "w2"));
    await until(() => shown(m.store).includes("top.sub.w2"));
    await sleep(50);
    // A new row goes in after the selected one, so only the set is fixed here.
    expect([...shown(m.store)].sort()).toEqual(["top.a", "top.clk", "top.rst", "top.sub.w0", "top.sub.w1", "top.sub.w2"]);
    expect(m.host.querySelectorAll('[role="treeitem"].is-unloaded').length).toBeGreaterThan(0);
    for (const name of ["w0", "w1", "w2"]) {
      const row = [...m.host.querySelectorAll('[role="treeitem"][data-decl]')].find((r) => r.querySelector(".wave-tree-name")?.textContent === name);
      expect(row?.classList.contains("is-unloaded"), name).toBe(false);
    }
    expect(errors).toEqual([]);
  });

  it("viewer-2 a request that failed is not asked for again with the next one", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const bytes = new TextEncoder().encode(TEXT);
    const whole = fakeFetch(bytes), broken = fakeFetch(bytes, { failAfter: 0 });
    let fail = false;
    const m = (mounted = await loadSubset("p-load-more-4", ((input, init) => (fail ? broken : whole).fetch(input, init)) as typeof fetch));
    fail = true;
    await click(await askFor(m, "w0"));
    await until(() => broken.reads > 0);
    await sleep(100);
    fail = false;
    await click(await askFor(m, "w1"));
    await until(() => shown(m.store).includes("top.sub.w1"));
    await sleep(50);
    expect(shown(m.store)).toEqual(["top.clk", "top.rst", "top.a", "top.sub.w1"]);
  });
});
