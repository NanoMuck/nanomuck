// @vitest-environment jsdom
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildModel, layoutOf, parseEventCsv, stepToX } from "../ide/spikeRaster";
import type { EventTable, RasterPalette } from "../ide/spikeRaster";
import { SpikeRasterViewer, type SpikeRasterViewerProps } from "./SpikeRasterViewer";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// Fixture files in the bench's format: a small Python simulation of the rules in docs/NEUROMORPHIC.md (not the Verilator
// bench itself), 300 steps, 8 neurons of which the last never fires. See the header of ide/spikeRaster.test.ts.
const fixtures = import.meta.glob("../../e2e/fixtures/*.csv", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const SPIKES = fixtures["../../e2e/fixtures/spikes.csv"].replace(/\r\n/g, "\n");
const INPUTS = fixtures["../../e2e/fixtures/inputs.csv"].replace(/\r\n/g, "\n");
const SMALL = "step,neuron\n2,0\n3,1\n5,0\n9,0\n10,0\n";

/** Colour names instead of values, so a test can tell what was painted with what. */
const P: RasterPalette = {
  background: "bg", stripe: "stripe", grid: "grid", ink: "ink", muted: "muted", spike: "spike", input: "input",
  rate: "rate", hit: "hit", select: "select",
};
const WHOLE: Partial<SpikeRasterViewerProps> = { title: "spikes.csv", inputs: INPUTS, neurons: 8, addresses: 8, steps: 300 };

interface Call { fn: string; args: unknown[]; fill: unknown; stroke: unknown; alpha: number }
function makeContext() {
  const state = { fillStyle: "?", strokeStyle: "?", globalAlpha: 1, lineWidth: 1, font: "", textAlign: "start", textBaseline: "alphabetic" };
  const log: Call[] = [];
  const record = (fn: string) => (...args: unknown[]) => { log.push({ fn, args, fill: state.fillStyle, stroke: state.strokeStyle, alpha: state.globalAlpha }); };
  const ctx = Object.assign(state, {
    save: record("save"), restore: record("restore"), clearRect: record("clearRect"), fillRect: record("fillRect"),
    strokeRect: record("strokeRect"), beginPath: record("beginPath"), moveTo: record("moveTo"), lineTo: record("lineTo"),
    closePath: record("closePath"), fill: record("fill"), stroke: record("stroke"), setLineDash: record("setLineDash"),
    fillText: record("fillText"), setTransform: record("setTransform"),
  });
  /** The last complete frame the viewer painted. */
  const frame = () => log.slice(Math.max(0, log.map((call) => call.fn).lastIndexOf("save")));
  const count = (fn: string, fill?: string) => frame().filter((call) => call.fn === fn && (fill === undefined || call.fill === fill)).length;
  return { ctx, log, frame, count, reset: () => { log.length = 0; } };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

let root: Root | null = null;
let context: ReturnType<typeof makeContext>;
const host = () => document.body.firstElementChild as HTMLElement;
const viewer = () => host().querySelector("section.sr-viewer")!;
const canvas = () => host().querySelector("canvas")!;
const text = (selector: string) => host().querySelector(selector)?.textContent ?? "";
const status = () => text('[role="status"]');
const readout = () => text(".sr-readout span:first-child");
const button = (label: string | RegExp) => [...host().querySelectorAll("button")].find((item) =>
  typeof label === "string" ? item.textContent?.trim() === label || item.getAttribute("aria-label") === label : label.test(`${item.textContent ?? ""} ${item.getAttribute("aria-label") ?? ""}`))!;
const sleep = (ms: number) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
const settle = () => sleep(0);
const rowsOfTable = () => [...host().querySelectorAll(".sr-table tbody tr")].map((row) => [...row.children].map((cell) => cell.textContent ?? ""));
const neuronOrder = () => [...host().querySelectorAll(".sr-table tbody th button")].map((item) => item.textContent);

async function render(props: Partial<SpikeRasterViewerProps> = {}) {
  const node = document.createElement("div");
  document.body.append(node);
  root = createRoot(node);
  const all = { spikes: SPIKES, palette: P, ...props } as SpikeRasterViewerProps;
  await act(async () => { root!.render(<SpikeRasterViewer {...all} />); });
  await settle();
  return all;
}
async function rerender(props: Partial<SpikeRasterViewerProps>) {
  await act(async () => { root!.render(<SpikeRasterViewer {...({ spikes: SPIKES, palette: P, ...props } as SpikeRasterViewerProps)} />); });
  await settle();
}

async function press(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  await act(async () => { canvas().dispatchEvent(event); });
  return event;
}
async function pointer(type: string, x: number, y: number, init: PointerEventInit = {}) {
  await act(async () => { canvas().dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true, button: 0, pointerId: 1, ...init })); });
}

const table = (csv: string, kind: "spikes" | "inputs" = "spikes"): EventTable => {
  const result = parseEventCsv(csv, kind);
  if (!result.ok) throw new Error("fixture does not parse");
  return result.table;
};
/** Where the viewer puts things on its 640 x 400 fallback canvas (a jsdom element measures 0), for the reference run. */
function geometry() {
  const model = buildModel(table(SPIKES), { neurons: 8, addresses: 8, steps: 300, inputs: table(INPUTS, "inputs") });
  const layout = layoutOf(model, 640, 400);
  const range = { ...model.domain };
  const x = (step: number) => stepToX(range, layout.left, layout.plotWidth, step);
  const spikeY = (neuron: number) => layout.spikes.top + (neuron + 0.5) * layout.spikes.rowHeight;
  const inputY = (address: number) => layout.inputs!.top + (address + 0.5) * layout.inputs!.rowHeight;
  return { model, layout, range, x, spikeY, inputY };
}

beforeEach(() => {
  context = makeContext();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context.ctx as never);
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("data-theme");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("spike raster viewer: a file given as text", () => {
  it("draws the bench's spikes and inputs and states what it shows", async () => {
    await render({ ...WHOLE, provenance: "reference run, tb/lif_array_tb.sv" });
    const view = canvas();
    expect(view.getAttribute("role")).toBe("img");
    expect(view.tabIndex).toBe(0);
    expect(view.getAttribute("aria-label")).toBe("Spike raster of spikes.csv: 92 spikes from 7 of 8 neurons over 300 steps.");
    expect(document.getElementById(view.getAttribute("aria-describedby")!)!.textContent).toContain("left and right arrows pan");
    expect(viewer().getAttribute("aria-label")).toBe("Spike raster viewer: spikes.csv");
    expect(status()).toBe("92 spikes from 7 of 8 neurons, from step 16 to step 263. Mean rate 0.0383 spikes per neuron per step over 300 steps (the run length given by the bench). Busiest neuron: 5 with 22 spikes. 1 silent neuron. 1,122 input events on 8 addresses.");
    expect(host().querySelectorAll('[role="status"]')).toHaveLength(1); // one live region: the summary
    expect(readout()).toBe("Whole run: steps 0 to 299");
    expect(text(".sr-readout")).toContain("92 spikes in view, one tick each");
    // one tick per event, in the colours of the palette
    expect(context.count("fillRect", "spike")).toBe(92);
    expect(context.count("fillRect", "input")).toBe(1122);
    expect(text(".sr-note")).toContain("Source: reference run, tb/lif_array_tb.sv.");
    expect(text(".sr-note")).toContain("92 spike rows and 1,122 input rows read.");
    expect(text(".sr-note")).toContain("not a model of a biological neuron");
    expect(host().querySelector('[role="alert"]')).toBeNull();
  });

  it("works with spikes alone: no input band, no declared sizes", async () => {
    await render({ spikes: SMALL });
    expect(canvas().getAttribute("aria-label")).toBe("Spike raster: 5 spikes from 2 of 2 neurons over 11 steps.");
    expect(viewer().getAttribute("aria-label")).toBe("Spike raster viewer");
    expect(context.count("fillRect", "spike")).toBe(5);
    expect(context.count("fillRect", "input")).toBe(0);
    expect(status()).toContain("(from step 0 to the last event; the run may have been longer)");
    expect(text(".sr-legend")).toContain("the 11 steps of the observation window (from step 0 to the last event in the files; the run may have been longer, which would lower every rate)");
    expect(button(/Inputs CSV/)).toBeUndefined();
    expect(text(".sr-how")).not.toContain("input events delivered");
  });

  it("gives every neuron a row in the table, the silent one too, and an honest n/a where a value is not defined", async () => {
    await render(WHOLE);
    const rows = rowsOfTable();
    expect(rows).toHaveLength(8);
    expect(rows[0]).toEqual(["0", "13", "0.0433", "5", "12.08", "52", "17", "162"]);
    expect(rows[1]).toEqual(["1", "10", "0.0333", "4", "6", "9", "16", "70"]);
    expect(rows[5]).toEqual(["5", "22", "0.0733", "4", "7.14", "40", "112", "262"]);
    expect(rows[7]).toEqual(["7", "0", "0", "n/a", "n/a", "n/a", "n/a", "n/a"]);
    expect(host().querySelector(".sr-table tbody tr:last-child td.sr-na")!.getAttribute("title")).toBe("Needs at least two spikes");
    expect(host().querySelector(".sr-table")!.getAttribute("aria-label")).toBe("Per-neuron statistics");
    expect(host().querySelector('[role="region"]')!.getAttribute("aria-label")).toBe("Per-neuron statistics, scrollable");
    expect(text(".sr-legend")).toContain("inter-spike interval");
    expect(text(".sr-legend")).toContain("the 300 steps of the observation window (the run length given by the bench)");
    expect(text("summary")).toBe("How to read this view");
    expect(host().textContent).toContain("Per-neuron statistics (8 neurons)");
  });

  it("sorts the table by spike count, and pages a long one", async () => {
    await render(WHOLE);
    expect(neuronOrder()).toEqual(["0", "1", "2", "3", "4", "5", "6", "7"]);
    const sort = host().querySelector<HTMLSelectElement>(".sr-table-tools select")!;
    const choose = async (value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(sort, value);
        sort.dispatchEvent(new Event("change", { bubbles: true }));
      });
    };
    await choose("most");
    expect(neuronOrder()).toEqual(["5", "4", "0", "3", "1", "6", "2", "7"]);
    await choose("fewest");
    expect(neuronOrder()).toEqual(["7", "2", "1", "6", "0", "3", "4", "5"]);
    await choose("neuron");
    expect(neuronOrder()).toEqual(["0", "1", "2", "3", "4", "5", "6", "7"]);

    await act(async () => root!.unmount());
    root = null; document.body.innerHTML = "";
    await render({ ...WHOLE, neurons: 250, inputs: undefined });
    expect(rowsOfTable()).toHaveLength(100);
    expect(text(".sr-legend")).toContain("Showing 100 of 250 neurons.");
    await act(async () => { button("Show 150 more").click(); });
    expect(rowsOfTable()).toHaveLength(250);
    expect(host().textContent).not.toContain("Showing 100 of 250");
  });
});

describe("spike raster viewer: a file given as a location or a loader", () => {
  it("shows a loading state until the text arrives, never a blank panel, then draws", async () => {
    const gate = deferred<string>();
    await render({ spikes: () => gate.promise });
    expect(status()).toContain("Loading spike events…");
    expect(viewer().getAttribute("aria-busy")).toBe("true");
    expect(host().querySelector("canvas")).toBeNull();
    await act(async () => { gate.resolve(SPIKES); });
    await settle();
    expect(viewer().getAttribute("aria-busy")).toBe("false");
    expect(canvas()).toBeTruthy();
    expect(status()).toContain("92 spikes");
  });

  it("fetches a url itself, checks the response, and says what went wrong", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({ ok: true, status: 200, statusText: "OK", headers: new Headers(), text: async () => SPIKES }));
    vi.stubGlobal("fetch", fetchMock);
    await render({ spikes: { url: "http://127.0.0.1:8000/api/v1/jobs/j1/artifacts/spikes.csv" } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:8000/api/v1/jobs/j1/artifacts/spikes.csv");
    expect(fetchMock.mock.calls[0][1]!.signal).toBeInstanceOf(AbortSignal);
    expect(status()).toContain("92 spikes");

    await act(async () => root!.unmount());
    root = null; document.body.innerHTML = "";
    fetchMock.mockImplementation(async () => ({ ok: false, status: 404, statusText: "Not Found", headers: new Headers(), text: async () => "" }));
    await render({ spikes: { url: "http://127.0.0.1:8000/missing.csv" } });
    const alert = host().querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("The spike file could not be loaded.");
    expect(alert.textContent).toContain("404 Not Found");
    expect(alert.textContent).toContain("Check that the run finished and wrote the file, then retry.");
    expect(host().querySelector("canvas")).toBeNull();

    // Retry asks again, and a good answer replaces the error
    fetchMock.mockImplementation(async () => ({ ok: true, status: 200, statusText: "OK", headers: new Headers(), text: async () => SPIKES }));
    await act(async () => { button("Retry").click(); });
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(host().querySelector('[role="alert"]')).toBeNull();
    expect(status()).toContain("92 spikes");
  });

  it("refuses a response that is too large to read into the page, and says what to do", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, statusText: "OK", headers: new Headers({ "content-length": String(65 * 1024 * 1024) }), text: async () => { throw new Error("must not be read"); } })));
    await render({ spikes: { url: "http://127.0.0.1:8000/huge.csv" } });
    const alert = host().querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("The file is 65.0 MB; the viewer reads at most 64.0 MB. Filter it first");
  });

  it("calls a loader once per identity, reports a rejection or a throw, and cancels on unmount", async () => {
    let signal: AbortSignal | undefined;
    const loader = vi.fn(async (s: AbortSignal) => { signal = s; return SPIKES; });
    await render({ spikes: loader });
    await rerender({ spikes: loader }); // the same function again: nothing is loaded again
    expect(loader).toHaveBeenCalledTimes(1);
    expect(signal!.aborted).toBe(false);
    await act(async () => root!.unmount());
    root = null;
    expect(signal!.aborted).toBe(true);
    document.body.innerHTML = "";

    await render({ spikes: () => Promise.reject(new Error("daemon says no")) });
    expect(text('[role="alert"]')).toContain("daemon says no");
    await act(async () => root!.unmount());
    root = null; document.body.innerHTML = "";
    await render({ spikes: () => { throw new Error("loader blew up"); } });
    expect(text('[role="alert"]')).toContain("loader blew up");
  });

  it("survives React.StrictMode, which runs every effect twice in development: the first request is cancelled and the second one wins", async () => {
    const signals: AbortSignal[] = [];
    const loader = vi.fn(async (signal: AbortSignal) => { signals.push(signal); return SPIKES; });
    const node = document.createElement("div");
    document.body.append(node);
    root = createRoot(node);
    await act(async () => { root!.render(<StrictMode><SpikeRasterViewer spikes={loader} inputs={INPUTS} palette={P} neurons={8} steps={300} /></StrictMode>); });
    await settle();
    expect(signals.length).toBe(2); // mounted, cleaned up, mounted again
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);
    expect(status()).toContain("92 spikes");
    expect(host().querySelector('[role="alert"]')).toBeNull();
    expect(context.count("fillRect", "spike")).toBe(92);
    expect(context.count("fillRect", "input")).toBe(1122);
    // the viewer still reacts: its listeners were set up once, not doubled or lost
    await press("+");
    expect(readout()).toBe("Steps 50 to 249 of 0 to 299");
    const wheel = new WheelEvent("wheel", { deltaY: 2000, clientX: 300, clientY: 150, bubbles: true, cancelable: true });
    await act(async () => { canvas().dispatchEvent(wheel); });
    expect(wheel.defaultPrevented).toBe(true);
    expect(readout()).toBe("Whole run: steps 0 to 299");
  });

  it("ignores a late answer for a source that is no longer wanted", async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    await render({ spikes: () => first.promise });
    const next = () => second.promise;
    await rerender({ spikes: next });
    await act(async () => { second.resolve(SMALL); });
    await settle();
    expect(status()).toContain("5 spikes");
    await act(async () => { first.resolve(SPIKES); }); // too late: it was for the first source
    await settle();
    expect(status()).toContain("5 spikes");
    expect(status()).not.toContain("92 spikes");
  });

  it("loads the input file separately: its failure keeps the spikes, says so, and Retry asks again", async () => {
    const inputs = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error("inputs.csv: 500 Internal Server Error")).mockResolvedValue(INPUTS);
    await render({ ...WHOLE, inputs });
    const alert = host().querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("The input file could not be loaded.");
    expect(alert.textContent).toContain("500 Internal Server Error");
    expect(alert.textContent).toContain("The spikes are shown without the input band.");
    expect(canvas()).toBeTruthy();
    expect(context.count("fillRect", "spike")).toBe(92);
    expect(context.count("fillRect", "input")).toBe(0);
    await act(async () => { button("Retry").click(); });
    await settle();
    expect(inputs).toHaveBeenCalledTimes(2);
    expect(host().querySelector('[role="alert"]')).toBeNull();
    expect(context.count("fillRect", "input")).toBe(1122);
  });

  it("says the spikes are shown without inputs while the inputs are still loading", async () => {
    const gate = deferred<string>();
    await render({ ...WHOLE, inputs: () => gate.promise });
    expect(host().textContent).toContain("Loading input events…");
    expect(context.count("fillRect", "spike")).toBe(92);
    await act(async () => { gate.resolve(INPUTS); });
    await settle();
    expect(host().textContent).not.toContain("Loading input events…");
    expect(context.count("fillRect", "input")).toBe(1122);
  });
});

describe("spike raster viewer: files that are empty or wrong", () => {
  it("says a header with no rows has no spikes, why that might be, and what to try, and draws nothing", async () => {
    await render({ spikes: "step,neuron\n" });
    expect(host().querySelector("canvas")).toBeNull();
    expect(status()).toContain("No spikes in this file");
    expect(status()).toContain("the network did not fire in this run");
    expect(status()).toContain("a stronger or longer input");
    expect(status()).toContain("read the simulation log");
    expect(context.log).toHaveLength(0);
  });

  it("says a file with no content at all is empty, not that the network was silent", async () => {
    await render({ spikes: "" });
    expect(host().querySelector("canvas")).toBeNull();
    expect(status()).toContain("The spike file is empty");
    expect(status()).toContain("not even the header line step,neuron");
    expect(status()).not.toContain("did not fire");
  });

  it("still shows the inputs when nothing fired, and says so", async () => {
    await render({ spikes: "step,neuron\n", inputs: INPUTS, neurons: 8, steps: 300 });
    expect(canvas()).toBeTruthy();
    expect(host().textContent).toContain("inputs arrived, but no neuron fired");
    expect(context.count("fillRect", "input")).toBe(1122);
    expect(context.count("fillRect", "spike")).toBe(0);
    expect(status()).toBe("No spikes were recorded in this file. 1,122 input events on 8 addresses.");
  });

  it("does not claim the network was silent when the spike file has no content at all, with inputs beside it", async () => {
    await render({ spikes: "", inputs: INPUTS, neurons: 8, steps: 300 });
    expect(canvas()).toBeTruthy();
    expect(text(".sr-banner")).toContain("The spike file is empty: it has no content at all, not even the header line step,neuron");
    expect(text(".sr-banner")).toContain("the bench most likely stopped before it wrote the spikes");
    expect(host().textContent).not.toContain("no neuron fired");
    expect(context.count("fillRect", "input")).toBe(1122);
    expect(context.count("fillRect", "spike")).toBe(0);
  });

  it("rejects a malformed file with every bad line number, draws nothing from it, and tells the user how to fix it", async () => {
    await render({ spikes: "step,neuron\n0,1\nx,2\n3,-1\n4,2\n5\n" });
    const alert = host().querySelector('[role="alert"]')!;
    expect(host().querySelector("canvas")).toBeNull();
    expect(alert.textContent).toContain("The spike file could not be read.");
    expect(alert.textContent).toContain("3 rows are malformed");
    expect(alert.textContent).toContain("never skips a row");
    expect(alert.textContent).toContain("two whole numbers, like 12,3, under the header step,neuron");
    const items = [...alert.querySelectorAll("li")].map((item) => item.textContent);
    expect(items[0]).toBe('Line 3: step "x" is not a whole number (0, 1, 2, ...) x,2');
    expect(items[1]).toContain('Line 4: neuron "-1"');
    expect(items[2]).toContain("Line 6: expected 2 comma-separated values like the header, found 1");
  });

  it("names a wrong header, and a swapped file, instead of drawing the wrong thing", async () => {
    await render({ spikes: INPUTS }); // the inputs file given as the spikes
    expect(text('[role="alert"]')).toContain('Line 1: the header must name the columns "step" and "neuron"');
    expect(host().querySelector("canvas")).toBeNull();
  });

  it("keeps the spikes when only the input file is malformed, and lists its bad lines", async () => {
    await render({ ...WHOLE, inputs: "step,address\n1,0\noops\n" });
    const alert = host().querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("The input file could not be read.");
    expect(alert.textContent).toContain("One row is malformed");
    expect(alert.textContent).toContain("Line 3");
    expect(canvas()).toBeTruthy();
    expect(context.count("fillRect", "spike")).toBe(92);
    expect(context.count("fillRect", "input")).toBe(0);
    expect(button(/Inputs CSV/)).toBeUndefined();
  });

  it("says plainly when only part of a big file was loaded, and when the data disagrees with the declared sizes", async () => {
    await render({ spikes: SMALL, maxEvents: 3 });
    expect(text(".sr-notes")).toContain("Spike file: only the first 3 rows were loaded; 2 more rows in the file were not read");
    expect(status()).toContain("3 spikes");
    await act(async () => root!.unmount());
    root = null; document.body.innerHTML = "";
    await render({ spikes: SMALL, neurons: 1, steps: 4 });
    const notes = text(".sr-notes");
    expect(notes).toContain("declared with 1 neuron: 2 rows are shown");
    expect(notes).toContain("beyond the declared run length of 4 steps");
  });

  it("notes that rows were not in step order and have been sorted", async () => {
    await render({ spikes: "step,neuron\n5,1\n2,0\n" });
    expect(text(".sr-notes")).toContain("not in step order");
  });

  it("asks for a spike file when none is given", async () => {
    await render({ spikes: undefined as unknown as string });
    expect(host().textContent).toContain("No spike file given");
    expect(host().querySelector("canvas")).toBeNull();
  });
});

describe("spike raster viewer: keyboard, wheel and pointer", () => {
  it("zooms, pans and fits from the keyboard, and leaves other keys to the browser", async () => {
    await render(WHOLE);
    const plus = await press("+");
    expect(plus.defaultPrevented).toBe(true);
    expect(readout()).toBe("Steps 50 to 249 of 0 to 299");
    expect(text(".sr-readout")).toContain("one tick each");
    await press("ArrowRight");
    expect(readout()).toBe("Steps 90 to 289 of 0 to 299");
    await press("ArrowLeft");
    await press("ArrowLeft");
    expect(readout()).toBe("Steps 10 to 209 of 0 to 299");
    await press("-");
    expect(readout()).toBe("Whole run: steps 0 to 299"); // back to the whole run
    await press("=");
    await press("=");
    expect(readout()).toBe("Steps 83 to 216 of 0 to 299"); // two steps of 1.5 about the middle: 300 / 2.25 steps
    await press("0");
    expect(readout()).toBe("Whole run: steps 0 to 299");
    await press("+");
    await press("Home");
    expect(readout()).toBe("Whole run: steps 0 to 299");
    // keys the viewer does not own, and browser shortcuts, are not swallowed
    expect((await press("a")).defaultPrevented).toBe(false);
    expect((await press("+", { ctrlKey: true })).defaultPrevented).toBe(false);
    expect((await press("ArrowUp")).defaultPrevented).toBe(false);
    expect(readout()).toBe("Whole run: steps 0 to 299");
  });

  it("repaints on every change of the view, with only the events in view", async () => {
    await render(WHOLE);
    expect(context.count("fillRect", "spike")).toBe(92);
    await press("+"); // steps 50 to 249
    const inView = SPIKES.trim().split("\n").slice(1).filter((line) => { const step = Number(line.split(",")[0]); return step >= 50 && step <= 249; }).length;
    expect(inView).toBeGreaterThan(0);
    expect(inView).toBeLessThan(92);
    expect(context.count("fillRect", "spike")).toBe(inView);
    expect(text(".sr-readout")).toContain(`${inView} spikes in view`);
    await press("0");
    expect(context.count("fillRect", "spike")).toBe(92);
  });

  it("has zoom and fit buttons that do the same", async () => {
    await render(WHOLE);
    expect(button("Fit the whole run in the window").disabled).toBe(true); // already fitted
    await act(async () => { button("Zoom in").click(); });
    expect(readout()).toBe("Steps 50 to 249 of 0 to 299");
    expect(button("Fit the whole run in the window").disabled).toBe(false);
    await act(async () => { button("Zoom out").click(); });
    expect(readout()).toBe("Whole run: steps 0 to 299");
    await act(async () => { button("Zoom in").click(); button("Zoom in").click(); });
    await act(async () => { button("Fit the whole run in the window").click(); });
    expect(readout()).toBe("Whole run: steps 0 to 299");
  });

  it("zooms with the wheel about the pointer and stops the page from scrolling; sideways scrolling pans", async () => {
    const { layout, x } = geometry();
    await render(WHOLE);
    const wheel = new WheelEvent("wheel", { deltaY: -200, clientX: x(150), clientY: layout.spikes.top, bubbles: true, cancelable: true });
    await act(async () => { canvas().dispatchEvent(wheel); });
    expect(wheel.defaultPrevented).toBe(true);
    const zoomed = readout();
    expect(zoomed).toMatch(/^Steps \d+ to \d+ of 0 to 299$/);
    const [first, last] = zoomed.match(/\d+/g)!.map(Number);
    expect(last - first).toBeLessThan(299);
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(150);
    expect(last).toBeGreaterThan(150); // the step under the pointer is still in view
    const out = new WheelEvent("wheel", { deltaY: 2000, clientX: x(150), clientY: layout.spikes.top, bubbles: true, cancelable: true });
    await act(async () => { canvas().dispatchEvent(out); });
    expect(readout()).toBe("Whole run: steps 0 to 299");
    // pan with a sideways swipe: to the right shows later steps
    await press("+");
    const before = Number(readout().match(/\d+/g)![0]);
    const swipe = new WheelEvent("wheel", { deltaX: 120, deltaY: 0, clientX: x(150), clientY: layout.spikes.top, bubbles: true, cancelable: true });
    await act(async () => { canvas().dispatchEvent(swipe); });
    expect(swipe.defaultPrevented).toBe(true);
    expect(Number(readout().match(/\d+/g)![0])).toBeGreaterThan(before);
  });

  it("carries the content along with the pointer while dragging, and fits on double-click", async () => {
    const { layout } = geometry();
    await render(WHOLE);
    await press("+"); // steps 50 to 249: 586 px show 200 steps
    const y = layout.spikes.top + 20;
    await pointer("pointerdown", 300, y);
    expect(canvas().dataset.dragging).toBe("true");
    await pointer("pointermove", 400, y); // 100 px to the right: 34 steps earlier
    expect(readout()).toBe("Steps 16 to 215 of 0 to 299");
    await pointer("pointermove", 100, y); // 200 px left of where it began would be 68 steps later: the run ends first
    expect(readout()).toBe("Steps 100 to 299 of 0 to 299");
    await pointer("pointerup", 100, y);
    expect(canvas().dataset.dragging).toBeUndefined();
    await act(async () => { canvas().dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
    expect(readout()).toBe("Whole run: steps 0 to 299");
  });

  it("does not move the view for a click, and focuses the drawing for the keyboard", async () => {
    await render(WHOLE);
    await pointer("pointerdown", 300, 200);
    await pointer("pointerup", 301, 200);
    expect(readout()).toBe("Whole run: steps 0 to 299");
    expect(document.activeElement).toBe(canvas());
  });
});

describe("spike raster viewer: what is under the pointer", () => {
  it("names the spike, its step, its neuron and the interval to that neuron's previous spike", async () => {
    const { x, spikeY } = geometry();
    await render(WHOLE);
    expect(host().querySelector(".sr-tooltip")).toBeNull();
    // neuron 5 fires first at step 112 and again at 119
    await pointer("pointermove", x(112), spikeY(5));
    expect(text(".sr-tooltip strong")).toBe("Neuron 5 · step 112");
    expect(text(".sr-tooltip span")).toBe("First spike of this neuron in the file");
    expect(text(".sr-readout")).toContain("Pointer: Neuron 5 · step 112. First spike of this neuron in the file");
    await pointer("pointermove", x(119), spikeY(5));
    expect(text(".sr-tooltip strong")).toBe("Neuron 5 · step 119");
    expect(text(".sr-tooltip span")).toBe("Inter-spike interval: 7 steps (previous spike at step 112)");
    // the ringed event is painted in the hit colour
    expect(context.log.filter((call) => call.fn === "strokeRect" && call.stroke === "hit").length).toBeGreaterThan(0);
    expect(host().querySelector(".sr-tooltip")!.getAttribute("aria-hidden")).toBe("true");
  });

  it("names an input event by its address, and the tooltip stays off where nothing is", async () => {
    const { x, inputY, spikeY } = geometry();
    await render(WHOLE);
    await pointer("pointermove", x(4), inputY(1)); // the first input event of the run: step 4, address 1
    expect(text(".sr-tooltip strong")).toBe("Input address 1 · step 4");
    expect(text(".sr-tooltip span")).toBe("First input event at this address");
    await pointer("pointermove", x(150), spikeY(7)); // neuron 7 never fires
    expect(host().querySelector(".sr-tooltip")).toBeNull();
    expect(text(".sr-readout")).toContain("Pointer: hover an event for its details");
  });

  it("drops the tooltip when the pointer leaves, and while dragging", async () => {
    const { x, spikeY } = geometry();
    await render(WHOLE);
    await pointer("pointermove", x(112), spikeY(5));
    expect(host().querySelector(".sr-tooltip")).not.toBeNull();
    await act(async () => { canvas().dispatchEvent(new MouseEvent("pointerout", { bubbles: true, relatedTarget: null })); });
    expect(host().querySelector(".sr-tooltip")).toBeNull();
    // hover again, then take hold of the drawing: the tooltip goes even though the whole run is shown and nothing can move
    await pointer("pointermove", x(112), spikeY(5));
    expect(host().querySelector(".sr-tooltip")).not.toBeNull();
    await pointer("pointerdown", x(112), spikeY(5));
    await pointer("pointermove", x(112) + 40, spikeY(5));
    expect(host().querySelector(".sr-tooltip")).toBeNull();
    await pointer("pointerup", x(112) + 40, spikeY(5));
  });

  it("follows the event when the view changes under a resting pointer", async () => {
    const { x, spikeY } = geometry();
    await render(WHOLE);
    await pointer("pointermove", x(112), spikeY(5));
    expect(text(".sr-tooltip strong")).toBe("Neuron 5 · step 112");
    await press("+"); // the same pixel now shows step 124.5: neuron 5's spike at 125 is 1.5 px away
    expect(text(".sr-tooltip strong")).toBe("Neuron 5 · step 125");
    expect(text(".sr-tooltip span")).toBe("Inter-spike interval: 6 steps (previous spike at step 119)");
  });

  it("keeps the tooltip inside the drawing: beside the event, left of it or above it where an edge leaves no room, never outside", async () => {
    const box = { width: 200, height: 80 };
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) { return this.classList.contains("sr-tooltip") ? box.width : 0; });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return this.classList.contains("sr-tooltip") ? box.height : 0; });
    const { x, spikeY } = geometry(); // the viewer's fallback canvas: 640 x 400
    await render(WHOLE);
    const place = () => { const tip = host().querySelector<HTMLElement>(".sr-tooltip")!; return [parseFloat(tip.style.left), parseFloat(tip.style.top)]; };
    // room on the right and below: 12 px right of the event and 12 px below it
    await pointer("pointermove", x(135), spikeY(4)); // neuron 4 fires at step 135
    expect(text(".sr-tooltip strong")).toBe("Neuron 4 · step 135");
    expect(place()[0]).toBeCloseTo(x(135) + 12, 6);
    expect(place()[1]).toBeCloseTo(spikeY(4) + 12, 6);
    // near the right edge (step 263 is at x of about 555 of 640): the box would end at 767, so it goes to the event's left
    await pointer("pointermove", x(263), spikeY(6));
    expect(text(".sr-tooltip strong")).toBe("Neuron 6 · step 263");
    expect(place()[0]).toBeCloseTo(x(263) - 12 - 200, 6);
    expect(place()[1]).toBeCloseTo(spikeY(6) + 12, 6);
    // near the bottom edge: a taller box goes above the event
    box.height = 150;
    await pointer("pointermove", x(262), spikeY(5)); // another event, so the tooltip is placed again
    expect(place()[0]).toBeCloseTo(x(262) - 12 - 200, 6);
    expect(place()[1]).toBeCloseTo(spikeY(5) - 12 - 150, 6);
    // a box wider than the drawing is held at its left edge instead of leaving through it
    box.width = 700;
    await pointer("pointermove", x(263), spikeY(6));
    expect(place()[0]).toBe(4);
    expect(place()[1]).toBeGreaterThanOrEqual(4);
    // the tooltip has no transform or flip attribute of its own any more: its position is the inline left and top
    expect(host().querySelector(".sr-tooltip")!.hasAttribute("data-flip-x")).toBe(false);
  });

  it("counts what a shaded cell holds when there are too many events to draw one by one", async () => {
    // 12 identical rows for every neuron and step: 48,000 events, over the 40,000 tick budget
    const rows: string[] = [];
    for (let step = 0; step < 500; step++) for (let neuron = 0; neuron < 8; neuron++) for (let copy = 0; copy < 12; copy++) rows.push(`${step},${neuron}`);
    const dense = `step,neuron\n${rows.join("\n")}\n`;
    await render({ spikes: dense, neurons: 8, steps: 500 });
    expect(readout()).toBe("Whole run: steps 0 to 499");
    expect(text(".sr-readout")).toContain("48,000 spikes in view, shaded cells of 5 steps (zoom in for single ticks)");
    expect(context.count("fillRect", "spike")).toBeGreaterThan(0);
    expect(context.count("fillRect", "spike")).toBeLessThanOrEqual(8 * 100);
    const model = buildModel(table(dense), { neurons: 8, steps: 500 });
    const layout = layoutOf(model, 640, 400);
    const at = (step: number, neuron: number) => [stepToX(model.domain, layout.left, layout.plotWidth, step), layout.spikes.top + (neuron + 0.5) * layout.spikes.rowHeight] as const;
    const [px, py] = at(250, 3);
    await pointer("pointermove", px, py);
    expect(text(".sr-tooltip strong")).toBe("Neuron 3 · step 250");
    const lines = [...host().querySelectorAll(".sr-tooltip span")].map((line) => line.textContent);
    expect(lines).toEqual(["Inter-spike interval: 1 step (previous spike at step 249)", "60 spikes of this neuron in steps 250 to 254 (one shaded cell)"]);
    // zoomed in far enough, every spike is a tick again
    await press("+"); await press("+"); await press("+");
    expect(text(".sr-readout")).toContain("one tick each");
  });
});

describe("spike raster viewer: highlighting a neuron", () => {
  it("highlights a neuron's row from the table, and again to clear it", async () => {
    await render(WHOLE);
    const three = () => host().querySelectorAll(".sr-table tbody tr")[3];
    const toggle = button("Neuron 3"); // the row header's name is just the neuron; the title says what the button does
    expect(toggle.getAttribute("title")).toBe("Highlight neuron 3's row in the raster");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(context.count("fillRect", "select")).toBe(0);
    await act(async () => { toggle.click(); });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(three().className).toBe("sr-selected");
    expect(context.count("fillRect", "select")).toBe(1);
    await act(async () => { button("Neuron 5").click(); }); // another neuron replaces it
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(context.count("fillRect", "select")).toBe(1);
    await act(async () => { button("Neuron 5").click(); });
    expect(context.count("fillRect", "select")).toBe(0);
  });

  it("highlights the row whose number is clicked on the drawing", async () => {
    const { layout, spikeY } = geometry();
    await render(WHOLE);
    await pointer("pointerdown", layout.left - 15, spikeY(2));
    await pointer("pointerup", layout.left - 15, spikeY(2));
    expect(button("Neuron 2").getAttribute("aria-pressed")).toBe("true");
    expect(context.count("fillRect", "select")).toBe(1);
    await pointer("pointerdown", layout.left - 15, spikeY(2));
    await pointer("pointerup", layout.left - 15, spikeY(2));
    expect(button("Neuron 2").getAttribute("aria-pressed")).toBe("false");
    // a click inside the plot selects nothing
    await pointer("pointerdown", layout.left + 50, spikeY(4));
    await pointer("pointerup", layout.left + 50, spikeY(4));
    expect(context.count("fillRect", "select")).toBe(0);
  });
});

describe("spike raster viewer: download", () => {
  async function withDownloads(run: (saved: { name: string; blob: Blob }[]) => Promise<void>) {
    const saved: { name: string; blob: Blob }[] = [];
    const created = URL.createObjectURL;
    const revoked = URL.revokeObjectURL;
    let last: Blob | null = null;
    URL.createObjectURL = ((blob: Blob) => { last = blob; return "blob:test"; }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = () => undefined;
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { saved.push({ name: this.download, blob: last! }); });
    try { await run(saved); } finally { click.mockRestore(); URL.createObjectURL = created; URL.revokeObjectURL = revoked; }
  }
  const read = (blob: Blob) => new Promise<string>((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.readAsText(blob); });

  it("downloads every spike in the bench's own format when the whole run is shown", async () => {
    await withDownloads(async (saved) => {
      await render(WHOLE);
      expect(button("Download CSV").getAttribute("title")).toBe("Download every spike as step,neuron CSV");
      await act(async () => { button("Download CSV").click(); });
      expect(saved.map((file) => file.name)).toEqual(["spikes.csv"]);
      expect(saved[0].blob.type).toBe("text/csv;charset=utf-8");
      expect(await read(saved[0].blob)).toBe(SPIKES);
      expect(text(".sr-readout")).toContain("Saved spikes.csv: 92 spikes.");
    });
  });

  it("downloads only the visible steps when zoomed, and says which", async () => {
    await withDownloads(async (saved) => {
      await render(WHOLE);
      await press("+"); // steps 50 to 249
      expect(button("Download CSV").getAttribute("title")).toBe("Download the spikes in the visible steps (50 to 249) as step,neuron CSV");
      await act(async () => { button("Download CSV").click(); });
      expect(saved[0].name).toBe("spikes-steps-50-249.csv");
      const expected = SPIKES.trim().split("\n").filter((line, index) => index === 0 || (Number(line.split(",")[0]) >= 50 && Number(line.split(",")[0]) <= 249));
      expect(await read(saved[0].blob)).toBe(`${expected.join("\n")}\n`);
      expect(text(".sr-readout")).toContain(`Saved spikes-steps-50-249.csv: ${expected.length - 1} spikes.`);
    });
  });

  it("downloads the input events and the statistics table too", async () => {
    await withDownloads(async (saved) => {
      await render(WHOLE);
      await act(async () => { button("Inputs CSV").click(); });
      await act(async () => { button("Statistics CSV").click(); });
      expect(saved.map((file) => file.name)).toEqual(["spikes-inputs.csv", "spikes-statistics.csv"]);
      expect(await read(saved[0].blob)).toBe(INPUTS);
      const stats = (await read(saved[1].blob)).trimEnd().split("\n");
      expect(stats[0]).toBe("neuron,spikes,rate_per_step,first_step,last_step,isi_count,isi_min,isi_mean,isi_max");
      expect(stats).toHaveLength(9);
      expect(stats[1].split(",").slice(0, 2)).toEqual(["0", "13"]);
      expect(stats[8]).toBe("7,0,0,,,,,,");
      expect(text(".sr-readout")).toContain("Saved spikes-statistics.csv: 8 neurons.");
    });
  });

  it("says when the file could not be saved", async () => {
    const created = URL.createObjectURL;
    URL.createObjectURL = (() => { throw new Error("disk full"); }) as typeof URL.createObjectURL;
    try {
      await render(WHOLE);
      await act(async () => { button("Download CSV").click(); });
      expect(text(".sr-readout")).toContain("Could not save the file: disk full");
    } finally { URL.createObjectURL = created; }
  });
});

describe("spike raster viewer: the raw file", () => {
  it("offers the raw file only when the host can open it: on the toolbar, and on a malformed spike file", async () => {
    await render(WHOLE);
    expect(button(/Raw CSV/)).toBeUndefined();
    await act(async () => root!.unmount());
    root = null; document.body.innerHTML = "";

    const open = vi.fn();
    await render({ ...WHOLE, onOpenRaw: open });
    expect(button("Raw CSV").getAttribute("title")).toBe("Open the spike file as plain text, exactly as the bench wrote it");
    await act(async () => { button("Raw CSV").click(); });
    expect(open).toHaveBeenCalledTimes(1);
    await act(async () => root!.unmount());
    root = null; document.body.innerHTML = "";

    // the malformed file is where the text matters most: the lines named in the message are in it
    await render({ spikes: "step,neuron\n0,1\nx,2\n", onOpenRaw: open });
    expect(text('[role="alert"]')).toContain("Line 3");
    await act(async () => { button("Open the file as text").click(); });
    expect(open).toHaveBeenCalledTimes(2);
    await act(async () => root!.unmount());
    root = null; document.body.innerHTML = "";

    await render({ spikes: "step,neuron\n0,1\nx,2\n" });
    expect(button("Open the file as text")).toBeUndefined();
    await act(async () => root!.unmount());
    root = null; document.body.innerHTML = "";

    // the callback opens the spike file, so a malformed input file does not offer it
    await render({ ...WHOLE, inputs: "step,address\noops\n", onOpenRaw: open });
    expect(text('[role="alert"]')).toContain("The input file could not be read.");
    expect(host().querySelector('[role="alert"] button')).toBeNull();
    expect(button("Raw CSV")).toBeTruthy();
  });
});

describe("spike raster viewer: colours, size and theme", () => {
  it("paints with the palette's colours, falling back to the dark theme's when no stylesheet supplies them", async () => {
    await render({ spikes: SMALL, palette: { rate: "rate" } }); // the sparkline shares the spike colour unless told apart
    expect(context.count("fillRect", "#6ea8fe")).toBe(5); // spike colour of the fallback palette
    expect(context.frame().find((call) => call.fn === "fillRect")!.fill).toBe("#0b0f14"); // the background first
  });

  it("reads the colours from the computed --sr-* variables every time it paints, so a theme change repaints in the new colours", async () => {
    await render({ spikes: SMALL, palette: { rate: "rate" } });
    expect(context.count("fillRect", "#6ea8fe")).toBe(5);
    canvas().style.setProperty("--sr-spike", "rgb(1, 2, 3)");
    canvas().style.setProperty("--sr-background", "rgb(250, 250, 250)");
    await act(async () => { document.documentElement.dataset.theme = "light"; }); // what the theme switch does
    await settle();
    expect(context.count("fillRect", "rgb(1, 2, 3)")).toBe(5);
    expect(context.frame().find((call) => call.fn === "fillRect")!.fill).toBe("rgb(250, 250, 250)");
    canvas().style.setProperty("--sr-spike", "rgb(4, 5, 6)");
    await act(async () => { document.documentElement.dataset.palette = "ocean"; }); // the same theme in another colour family
    await settle();
    delete document.documentElement.dataset.palette;
    expect(context.count("fillRect", "rgb(4, 5, 6)")).toBe(5);
    // an explicit palette prop still wins
    await rerender({ spikes: SMALL, palette: { spike: "magenta", rate: "rate" } });
    expect(context.count("fillRect", "magenta")).toBe(5);
    expect(context.count("fillRect", "rgb(1, 2, 3)")).toBe(0);
  });

  it("takes the canvas size from its stage, in device pixels, and follows a resize", async () => {
    let callback: (() => void) | null = null;
    vi.stubGlobal("ResizeObserver", class { constructor(cb: () => void) { callback = cb; } observe() {} disconnect() {} });
    const size = { width: 800, height: 500 };
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const stage = this.classList.contains("sr-stage");
      return { x: 0, y: 0, left: 0, top: 0, right: stage ? size.width : 0, bottom: stage ? size.height : 0, width: stage ? size.width : 0, height: stage ? size.height : 0, toJSON: () => ({}) };
    });
    Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
    try {
      await render(WHOLE);
      expect([canvas().width, canvas().height]).toEqual([1600, 1000]);
      expect(context.frame()[0]).toMatchObject({ fn: "save" });
      expect(context.log.filter((call) => call.fn === "setTransform").at(-1)!.args).toEqual([2, 0, 0, 2, 0, 0]);
      expect(context.frame()[1]).toMatchObject({ fn: "clearRect", args: [0, 0, 800, 500] });
      size.width = 600; size.height = 300;
      await act(async () => { callback!(); });
      expect([canvas().width, canvas().height]).toEqual([1200, 600]);
      expect(context.frame()[1]).toMatchObject({ fn: "clearRect", args: [0, 0, 600, 300] });
    } finally { Object.defineProperty(window, "devicePixelRatio", { value: 1, configurable: true }); }
  });

  it("re-reads the pixel ratio when the window is resized or zoomed, though the stage keeps its size, and stops listening on unmount", async () => {
    vi.stubGlobal("ResizeObserver", class { constructor(_cb: () => void) {} observe() {} disconnect() {} });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const stage = this.classList.contains("sr-stage");
      return { x: 0, y: 0, left: 0, top: 0, right: stage ? 800 : 0, bottom: stage ? 500 : 0, width: stage ? 800 : 0, height: stage ? 500 : 0, toJSON: () => ({}) };
    });
    try {
      await render(WHOLE);
      expect([canvas().width, canvas().height]).toEqual([800, 500]);
      Object.defineProperty(window, "devicePixelRatio", { value: 1.5, configurable: true });
      await act(async () => { window.dispatchEvent(new Event("resize")); }); // what page zoom and a move to another display send
      expect([canvas().width, canvas().height]).toEqual([1200, 750]);
      expect(context.log.filter((call) => call.fn === "setTransform").at(-1)!.args).toEqual([1.5, 0, 0, 1.5, 0, 0]);
      const element = canvas();
      await act(async () => root!.unmount());
      root = null;
      Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
      window.dispatchEvent(new Event("resize")); // nobody is listening any more: nothing throws, nothing is redrawn
      expect([element.width, element.height]).toEqual([1200, 750]);
    } finally { Object.defineProperty(window, "devicePixelRatio", { value: 1, configurable: true }); }
  });

  it("keeps the last size while the tile is hidden and measures zero", async () => {
    let callback: (() => void) | null = null;
    vi.stubGlobal("ResizeObserver", class { constructor(cb: () => void) { callback = cb; } observe() {} disconnect() {} });
    const size = { width: 700, height: 420 };
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const stage = this.classList.contains("sr-stage");
      return { x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: stage ? size.width : 0, height: stage ? size.height : 0, toJSON: () => ({}) };
    });
    await render(WHOLE);
    expect(context.frame()[1]).toMatchObject({ args: [0, 0, 700, 420] });
    size.width = 0; size.height = 0;
    await act(async () => { callback!(); });
    expect(context.frame()[1]).toMatchObject({ args: [0, 0, 700, 420] });
  });

  it("says so, and leaves the table, when the environment cannot draw", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    await render(WHOLE);
    expect(text(".sr-overlay")).toContain("cannot draw the raster");
    expect(rowsOfTable()).toHaveLength(8);
  });

  it("starts the table open and the explanation closed, and explains the picture in plain words", async () => {
    await render(WHOLE);
    const [how, stats] = [...host().querySelectorAll("details")];
    expect(how.open).toBe(false);
    expect(stats.open).toBe(true);
    const words = how.textContent ?? "";
    expect(words).toContain("Each tick is one spike");
    expect(words).toContain("input events delivered to the network");
    expect(words).toContain("A step is one tick of the design, not a unit of time");
    expect(words).not.toMatch(/\b(blue|amber|red|green)\b/i); // swatches carry the colours, so the words stay true in every theme
    expect(host().querySelectorAll(".sr-swatch").length).toBeGreaterThanOrEqual(4);
  });
});
