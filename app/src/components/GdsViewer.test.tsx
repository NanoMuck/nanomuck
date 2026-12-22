// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { GdsInfo, GdsWindow } from "../ide/pipeline";
import { GdsViewer, type GdsClient, type Props } from "./GdsViewer";

vi.mock("../api/client", () => ({ api: { gdsInfo: vi.fn(), gdsWindow: vi.fn() } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const PATH = ".wafersmith/runs/asic-1/design/runs/asic-1/final/gds/counter.gds";
const DESCRIPTOR = "C:/Projects/base2/m1/m1.sbproj";

const info = (over: Partial<GdsInfo> = {}): GdsInfo => ({
  file: "counter.gds", bytes: 339734, top: "counter", topCells: ["counter"], dbuUm: 0.001, cells: 20,
  bboxUm: [0, 0, 100, 100], palette: "pdk",
  layers: [
    { layer: 65, datatype: 20, key: "65/20", name: "diff.drawing", color: "#00ff00", shapes: 3 },
    { layer: 67, datatype: 20, key: "67/20", name: "li1.drawing", color: "#ffe6bf", shapes: 2 },
    { layer: 68, datatype: 20, key: "68/20", name: "met1.drawing", color: "#0000ff", shapes: 5 },
    { layer: 69, datatype: 20, key: "69/20", name: "met2.drawing", color: "#ff00ff", shapes: 4 },
  ],
  ...over,
});

// Layers deliberately out of order, as the daemon returns them. 4 shapes, all inside the fitted view.
const windowOf = (over: Partial<GdsWindow> = {}): GdsWindow => ({
  windowUm: [-25, -25, 125, 125], minSizeUm: 0.26, shapes: 4, truncated: false,
  layers: [
    { key: "68/20", layer: 68, datatype: 20, boxes: [[10, 10, 40, 14], [50, 50, 60, 52]], polygons: [], skippedSmall: 0 },
    { key: "65/20", layer: 65, datatype: 20, boxes: [[20, 20, 70, 60]], polygons: [[[5, 5, 15, 5, 15, 15, 5, 15]]], skippedSmall: 7 },
  ],
  instances: [{ cell: "inv_1", bbox: [20, 20, 70, 60] }],
  ...over,
});

/** The daemon answers a window with the area and the minimum size that were asked for. */
function fakeClient(over: { info?: GdsClient["info"]; window?: GdsClient["window"] } = {}) {
  return {
    info: vi.fn<GdsClient["info"]>(over.info ?? (async () => info())),
    window: vi.fn<GdsClient["window"]>(over.window ?? (async (_descriptor, _path, box, options) => windowOf({ windowUm: box, minSizeUm: options?.minSize ?? 0 }))),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

/** A 2D context that records what the viewer paints, with the fill colour in force at each call. */
function makeContext() {
  const state = { fillStyle: "", strokeStyle: "", globalAlpha: 1, lineWidth: 1, font: "", textBaseline: "alphabetic" };
  const log: { fn: string; fill: unknown; stroke: unknown; args: unknown[] }[] = [];
  const record = (fn: string) => (...args: unknown[]) => { log.push({ fn, fill: state.fillStyle, stroke: state.strokeStyle, args }); };
  const ctx = Object.assign(state, {
    save: record("save"), restore: record("restore"), clearRect: record("clearRect"), fillRect: record("fillRect"),
    strokeRect: record("strokeRect"), beginPath: record("beginPath"), moveTo: record("moveTo"), lineTo: record("lineTo"),
    closePath: record("closePath"), fill: record("fill"), stroke: record("stroke"), setLineDash: record("setLineDash"),
    fillText: record("fillText"), drawImage: record("drawImage"), setTransform: record("setTransform"),
  });
  const count = (fn: string, fill?: string) => log.filter((call) => call.fn === fn && (fill === undefined || call.fill === fill)).length;
  return { ctx, log, count, reset: () => { log.length = 0; } };
}

let root: Root | null = null;
let context: ReturnType<typeof makeContext>;
const host = () => document.body.firstElementChild as HTMLElement;
const status = () => host().querySelector('[role="status"]')?.textContent ?? "";
const layerNames = () => [...host().querySelectorAll(".gds-layer-name")].map((node) => node.textContent);
const checkbox = (label: string) => host().querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
const button = (text: string | RegExp) => [...host().querySelectorAll("button")].find((item) => typeof text === "string" ? item.textContent?.trim() === text : text.test(item.textContent ?? ""))!;
/** Icon buttons are named by aria-label. */
const labelled = (label: string) => host().querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const sleep = (ms: number) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
const settle = () => sleep(0);
/** Longer than the viewer's 120 ms debounce. */
const pause = () => sleep(260);
const micrometresPerPixel = () => Number(/([\d.]+) µm per pixel/.exec(status())![1]);

async function render(props: Partial<Props> = {}) {
  const node = document.createElement("div");
  document.body.append(node);
  root = createRoot(node);
  const all: Props = { descriptorPath: DESCRIPTOR, path: PATH, client: fakeClient(), ...props };
  await act(async () => { root!.render(<GdsViewer {...all} />); });
  await settle();
  return all;
}

async function press(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  const canvas = host().querySelector("canvas")!;
  await act(async () => { canvas.dispatchEvent(event); });
  return event;
}

beforeEach(() => {
  context = makeContext();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context.ctx as never);
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("GDS viewer", () => {
  it("loads the file, fits the die, asks for every layer and states what it drew", async () => {
    const client = fakeClient();
    await render({ client, title: "counter.gds", pdk: "sky130A" });
    expect(client.info).toHaveBeenCalledWith(DESCRIPTOR, PATH);
    expect(client.window).toHaveBeenCalledTimes(1);
    const [descriptor, path, box, options] = client.window.mock.calls[0];
    expect([descriptor, path]).toEqual([DESCRIPTOR, PATH]);
    expect(box).toHaveLength(4);
    expect(box[0]).toBeLessThan(0); // the visible area plus a margin
    expect(box[2]).toBeGreaterThan(100);
    // every layer: no layers filter; no outlines asked for; a signal so the request can be aborted (UI-09, UI-10)
    expect(options).toEqual({ minSize: expect.any(Number), maxShapes: 120000, signal: expect.any(AbortSignal) });
    expect(options!.minSize).toBeCloseTo(0.227, 3); // about 0.8 px at the fitted 3.52 px per micrometre

    expect(layerNames()).toEqual(["diff.drawing", "li1.drawing", "met1.drawing", "met2.drawing"]);
    expect([...host().querySelectorAll(".gds-layer-count")].map((node) => node.textContent)).toEqual(["3", "2", "5", "4"]);
    expect(["#00ff00", "rgb(0, 255, 0)"]).toContain((host().querySelector(".gds-swatch") as HTMLElement).style.backgroundColor);

    const text = status();
    expect(text).toContain("File counter.gds");
    expect(text).toContain("Top cell counter");
    expect(text).toContain("Die 100 × 100 µm");
    expect(text).toContain("4 shapes drawn");
    expect(text).toContain("0.28 µm per pixel");
    expect(text).toContain("7 shapes under a pixel are skipped");
    expect(text).not.toContain("dropped");
    expect(host().textContent).toContain("Layer names and colours: SKY130A KLayout layer properties");
    expect(host().textContent).toContain("4 of 4 shown");

    const canvas = host().querySelector("canvas")!;
    expect(canvas.getAttribute("role")).toBe("img");
    expect(canvas.getAttribute("aria-label")).toContain("counter.gds");
    expect(canvas.getAttribute("aria-label")).toContain("4 shapes drawn");
    expect(canvas.tabIndex).toBe(0);
    expect(document.getElementById(canvas.getAttribute("aria-describedby")!)!.textContent).toContain("arrow keys pan");
    expect(context.count("fillRect")).toBe(3); // three boxes
    expect(context.count("fill")).toBe(1); // one polygon
    expect(host().querySelector('[role="alert"]')).toBeNull();
  });

  it("names the palette source honestly", async () => {
    await render({ client: fakeClient() });
    expect(host().textContent).toContain("Layer names and colours: the PDK's KLayout layer properties");
    await act(async () => root!.unmount());
    root = null; document.body.innerHTML = "";
    await render({ client: fakeClient({ info: async () => info({ palette: "generated" }) }) });
    expect(host().textContent).toContain("Generated colours: the PDK layer file was not found");
  });

  it("says in the words of the service where the names come from, or why there are none", async () => {
    const note = "Generated colours: no process is chosen in the project settings";
    await render({ client: fakeClient({ info: async () => info({ palette: "generated", paletteNote: note }) }) });
    expect(host().querySelector(".gds-provenance")!.textContent).toBe(note);
  });

  it("reads a file of the project again on request", async () => {
    const client = fakeClient();
    await render({ client, refresh: true });
    expect(client.info).toHaveBeenCalledTimes(1);
    const button = host().querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')!;
    await act(async () => { button.click(); });
    expect(client.info).toHaveBeenCalledTimes(2);
    await act(async () => root!.unmount());
    root = null; document.body.innerHTML = "";
    await render({ client: fakeClient() });   // the file of a run never changes
    expect(host().querySelector('button[aria-label="Refresh"]')).toBeNull();
  });

  it("repaints at once when a layer is toggled, without asking the daemon again", async () => {
    const client = fakeClient();
    await render({ client });
    expect(context.count("fillRect", "#0000ff")).toBe(2);
    const met1 = checkbox("met1.drawing (68/20)");
    expect(met1.checked).toBe(true);
    context.reset();
    await act(async () => { met1.click(); });
    expect(met1.checked).toBe(false);
    expect(context.count("fillRect", "#0000ff")).toBe(0); // hidden: nothing in its colour
    expect(context.count("fillRect", "#00ff00")).toBe(1); // the rest is repainted in the same frame
    expect(host().textContent).toContain("3 of 4 shown");
    expect(status()).toContain("2 shapes drawn");
    context.reset();
    await act(async () => { met1.click(); });
    expect(context.count("fillRect", "#0000ff")).toBe(2);
    await pause();
    expect(client.window).toHaveBeenCalledTimes(1);
  });

  it("has All, None and Metals only presets and a cell outline toggle", async () => {
    const client = fakeClient();
    await render({ client });
    const checked = () => [...host().querySelectorAll<HTMLInputElement>(".gds-layer input")].map((box) => box.checked);
    await act(async () => { button("None").click(); });
    expect(checked()).toEqual([false, false, false, false]);
    expect(status()).toContain("0 shapes drawn");
    await act(async () => { button("Metals only").click(); });
    expect(checked()).toEqual([false, true, true, true]); // li1, met1 and met2 are metals; diff is not
    await act(async () => { button("All").click(); });
    expect(checked()).toEqual([true, true, true, true]);

    const outlines = button("Cell outlines");
    expect(outlines.getAttribute("aria-pressed")).toBe("false");
    // The colour is the computed one of the canvas: a browser painted the keyword "currentColor" black, on the dark picture.
    host().querySelector("canvas")!.style.color = "rgb(217, 222, 232)";
    const outlined = () => context.log.filter((call) => call.fn === "strokeRect" && call.stroke === "rgb(217, 222, 232)");
    expect(outlined()).toHaveLength(0);
    expect(client.window.mock.calls[0][3]!.cells).toBeUndefined(); // the daemon scans no cell instance unless asked
    context.reset();
    await act(async () => { outlines.click(); });
    await settle();
    expect(outlines.getAttribute("aria-pressed")).toBe("true");
    // The window held was asked for without outlines, so turning them on asks again, once, with `cells` (UI-10).
    expect(client.window).toHaveBeenCalledTimes(2);
    expect(client.window.mock.calls[1][3]!.cells).toBe(true);
    expect(outlined().length).toBeGreaterThan(0);
    expect(context.count("fillText")).toBeGreaterThan(0); // the cell name
    context.reset();
    await act(async () => { outlines.click(); });
    expect(outlined()).toHaveLength(0);
    await pause();
    expect(client.window).toHaveBeenCalledTimes(2); // turning them off needs nothing from the daemon
  });

  it("disables Metals only when no layer name looks like a metal", async () => {
    const plain = info({ palette: "generated", layers: [{ layer: 1, datatype: 0, key: "1/0", name: "1/0", color: "#d6b641", shapes: 4 }] });
    await render({ client: fakeClient({ info: async () => plain }) });
    expect(button("Metals only").disabled).toBe(true);
    expect(button("All").disabled).toBe(false);
  });

  it("filters the layer list by name or layer/datatype", async () => {
    await render();
    const input = host().querySelector<HTMLInputElement>('input[aria-label="Filter layers"]')!;
    const type = (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await type("met");
    expect(layerNames()).toEqual(["met1.drawing", "met2.drawing"]);
    await type("68/20");
    expect(layerNames()).toEqual(["met1.drawing"]);
    await type("zzz");
    expect(layerNames()).toEqual([]);
    expect(host().textContent).toContain("No layer matches the filter.");
    await type("");
    expect(layerNames()).toHaveLength(4);
    // hidden by the filter is not hidden in the drawing
    expect(host().textContent).toContain("4 of 4 shown");
  });

  it("says plainly that shapes were dropped, and a hidden layer then gets the budget", async () => {
    const answers = [windowOf({ truncated: true }), windowOf({ truncated: false, shapes: 2 })];
    const client = fakeClient({ window: async () => answers.shift()! });
    await render({ client });
    expect(status()).toContain("Shapes were dropped");
    expect(status()).toContain("Zoom in or hide layers");
    expect(client.window).toHaveBeenCalledTimes(1);
    expect(client.window.mock.calls[0][3]!.layers).toBeUndefined();
    // Hiding a layer cannot free budget that all layers competed for, so the viewer asks again for the visible ones only.
    await act(async () => { checkbox("diff.drawing (65/20)").click(); });
    await pause();
    expect(client.window).toHaveBeenCalledTimes(2);
    expect(client.window.mock.calls[1][3]!.layers).toEqual(["67/20", "68/20", "69/20"]);
    expect(status()).not.toContain("dropped");
  });

  it("says what cut a window short: the shape budget, too much polygon detail, or too much to scan in time", async () => {
    // The daemon stops a scan at a bound of its own (a deliberately nested layout would otherwise keep it busy
    // for minutes): the viewer must not blame the shape budget for that.
    const work = fakeClient({ window: async () => windowOf({ truncated: true, limit: "work" }) });
    await render({ client: work });
    expect(status()).toContain("Drawing stopped early");
    expect(status()).toContain("too many shapes to scan in time");
    expect(status()).not.toContain("more than");
    await act(async () => root!.unmount());
    root = null;
    document.body.innerHTML = "";
    const corners = fakeClient({ window: async () => windowOf({ truncated: true, limit: "vertices" }) });
    await render({ client: corners });
    expect(status()).toContain("too much polygon detail");
    await act(async () => root!.unmount());
    root = null;
    document.body.innerHTML = "";
    const shapes = fakeClient({ window: async () => windowOf({ truncated: true, limit: "shapes" }) });
    await render({ client: shapes });
    expect(status()).toContain("more than 120,000 shapes");
    expect(status()).toContain("Zoom in or hide layers");
  });

  it("says from which size on a full picture is drawn, and asks again for the visible layers alone", async () => {
    const chip = windowOf({ drawnSizeUm: 37.696, layers: windowOf().layers.map((layer) => ({ ...layer, skippedSmall: 5 })) });
    const client = fakeClient({ window: async () => chip });
    await render({ client });
    expect(status()).toContain("only those of 38 µm and more are drawn");
    expect(status()).not.toContain("under a pixel"); // the shapes left out here are larger than that
    expect(client.window.mock.calls[0][3]!.layers).toBeUndefined();
    await act(async () => { host().querySelector<HTMLInputElement>(".gds-layer input")!.click(); });
    await pause();
    expect(client.window.mock.calls.at(-1)![3]!.layers).toEqual(["67/20", "68/20", "69/20"]); // fewer layers leave room for smaller shapes
  });

  it("draws the cell outlines of a full picture when no layer is shown", async () => {
    const client = fakeClient({ window: async () => windowOf({ drawnSizeUm: 37.696 }) });
    await render({ client });
    await act(async () => { button("None").click(); });
    await pause();
    const before = client.window.mock.calls.length; // no layer and no outlines: nothing to ask for
    await act(async () => { button("Cell outlines").click(); });
    await settle();
    expect(client.window.mock.calls.length).toBe(before + 1);
    expect(client.window.mock.calls.at(-1)![3]!).toMatchObject({ layers: [], cells: true });
  });

  it("asks only for the visible layers of a file too big to count, and shows a dash for each count", async () => {
    const huge = info({ layers: info().layers.map((layer) => ({ ...layer, shapes: null })) });
    const client = fakeClient({ info: async () => huge });
    await render({ client });
    expect([...host().querySelectorAll(".gds-layer-count")].map((node) => node.textContent)).toEqual(["-", "-", "-", "-"]);
    expect(client.window.mock.calls[0][3]!.layers).toEqual(["65/20", "67/20", "68/20", "69/20"]);
    await act(async () => { checkbox("met2.drawing (69/20)").click(); }); // hiding needs no new data
    await pause();
    expect(client.window).toHaveBeenCalledTimes(1);
    await press("+"); // a zoom step while met2 is hidden fetches only what is visible
    await pause();
    expect(client.window).toHaveBeenCalledTimes(2);
    expect(client.window.mock.calls[1][3]!.layers).toEqual(["65/20", "67/20", "68/20"]);
    await act(async () => { checkbox("met2.drawing (69/20)").click(); }); // showing it needs data that was never loaded
    await pause();
    expect(client.window).toHaveBeenCalledTimes(3);
    expect(client.window.mock.calls[2][3]!.layers).toEqual(["65/20", "67/20", "68/20", "69/20"]);
    await act(async () => { button("None").click(); }); // nothing visible: nothing to ask for
    await pause();
    expect(client.window).toHaveBeenCalledTimes(3);
  });

  it("shows a daemon error in an alert, and Retry asks again", async () => {
    let broken = true;
    const client = fakeClient({ info: async () => { if (broken) throw new Error("counter.gds is not a readable GDSII file: bad header"); return info(); } });
    await render({ client, onOpenNative: vi.fn() });
    const alert = host().querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("counter.gds is not a readable GDSII file: bad header");
    expect(alert.textContent).toContain("The file may still open in native klayout.");
    expect(client.info).toHaveBeenCalledTimes(1);
    expect(client.window).not.toHaveBeenCalled();
    expect(host().querySelector('[role="status"]')).toBeNull(); // the alert is the only live region
    expect(host().querySelector("canvas")!.getAttribute("aria-label")).toContain("could not be loaded");
    expect(button("Open KLayout")).toBeTruthy(); // the escape hatch stays (the strip says it in two words; the tooltip has the long form)
    broken = false;
    await act(async () => { button("Retry").click(); });
    await settle();
    expect(client.info).toHaveBeenCalledTimes(2);
    expect(host().querySelector('[role="alert"]')).toBeNull();
    expect(layerNames()).toHaveLength(4);
    expect(client.window).toHaveBeenCalledTimes(1);
  });

  it("keeps the drawing and offers Retry when only a window request fails", async () => {
    let failures = 1;
    const client = fakeClient({ window: async () => { if (failures-- > 0) throw new Error("500 Internal Server Error"); return windowOf(); } });
    await render({ client });
    const alert = host().querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("The shapes for this view could not be loaded.");
    expect(alert.textContent).toContain("500 Internal Server Error");
    expect(layerNames()).toHaveLength(4); // the layer list is still there
    expect(host().querySelector("canvas")).toBeTruthy();
    await act(async () => { button("Retry").click(); });
    await settle();
    expect(client.window).toHaveBeenCalledTimes(2);
    expect(host().querySelector('[role="alert"]')).toBeNull();
    expect(status()).toContain("4 shapes drawn");
  });

  it("shows a loading state until the layout arrives, never a blank panel", async () => {
    const gate = deferred<GdsInfo>();
    const client = fakeClient({ info: () => gate.promise });
    await render({ client });
    expect(status()).toContain("Loading layout from counter.gds");
    expect(host().textContent).toContain("Loading layout…");
    expect(host().querySelector("canvas")!.getAttribute("aria-label")).toContain("loading");
    expect(labelled("Fit layout to the window").disabled).toBe(true);
    await act(async () => { gate.resolve(info()); });
    await settle();
    expect(status()).toContain("Top cell counter");
    expect(host().textContent).not.toContain("Loading layout…");
  });

  it("ignores the answer to an older request", async () => {
    const first = deferred<GdsWindow>();
    const second = deferred<GdsWindow>();
    const pending = [first.promise, second.promise];
    const client = fakeClient({ window: () => pending.shift()! });
    await render({ client });
    expect(client.window).toHaveBeenCalledTimes(1);
    await press("+"); // zooming makes the first request stale
    await pause();
    expect(client.window).toHaveBeenCalledTimes(2);
    await act(async () => { second.resolve(windowOf({ shapes: 4 })); });
    await settle();
    expect(status()).toContain("shapes drawn");
    expect(status()).not.toContain("dropped");
    await act(async () => { first.resolve(windowOf({ truncated: true })); }); // late and stale: must not replace the newer one
    await settle();
    expect(status()).not.toContain("dropped");
  });

  it("zooms and fits from the keyboard, then asks for finer detail after a pause", async () => {
    const client = fakeClient();
    await render({ client });
    const fitted = micrometresPerPixel();
    const event = await press("+");
    expect(event.defaultPrevented).toBe(true);
    await sleep(60); // one animation frame
    const zoomedIn = micrometresPerPixel();
    expect(zoomedIn).toBeLessThan(fitted);
    await pause();
    expect(client.window).toHaveBeenCalledTimes(2); // debounced: one request for the zoom step
    expect(client.window.mock.calls[1][3]!.minSize!).toBeLessThan(client.window.mock.calls[0][3]!.minSize!);
    await press("-"); await press("-");
    await sleep(60);
    expect(micrometresPerPixel()).toBeGreaterThan(fitted);
    await press("0");
    await sleep(60);
    expect(micrometresPerPixel()).toBeCloseTo(fitted, 2);
    await pause();
    // keys the viewer does not own are left alone
    expect((await press("a")).defaultPrevented).toBe(false);
    expect((await press("+", { ctrlKey: true })).defaultPrevented).toBe(false); // the browser's own zoom
  });

  it("pans with the arrow keys and does not ask again for a small move inside the loaded area", async () => {
    const client = fakeClient();
    await render({ client });
    const canvas = host().querySelector("canvas")!;
    const pointer = (x: number, y: number) => act(async () => { canvas.dispatchEvent(new MouseEvent("pointermove", { clientX: x, clientY: y, bubbles: true })); });
    await pointer(320, 200); // the canvas centre shows the die centre
    await sleep(60);
    expect(status()).toContain("Pointer x 50.00 µm, y 50.00 µm");
    await press("ArrowRight"); // the view moves right: 80 px is 22.7 um at 3.52 px per um
    await sleep(60);
    expect(status()).toContain("Pointer x 72.73 µm, y 50.00 µm");
    await pause();
    expect(client.window).toHaveBeenCalledTimes(1); // still inside the padded window
  });

  it("zooms with the wheel about the pointer and stops the page from scrolling", async () => {
    await render();
    const canvas = host().querySelector("canvas")!;
    const move = (x: number, y: number) => act(async () => { canvas.dispatchEvent(new MouseEvent("pointermove", { clientX: x, clientY: y, bubbles: true })); });
    const under = () => { const found = /Pointer x (-?[\d.]+) µm, y (-?[\d.]+) µm/.exec(status())!; return [Number(found[1]), Number(found[2])]; };
    const before = micrometresPerPixel();
    await move(100, 100);
    await sleep(60);
    const anchor = under();
    const wheel = new WheelEvent("wheel", { deltaY: -100, clientX: 100, clientY: 100, bubbles: true, cancelable: true });
    await act(async () => { canvas.dispatchEvent(wheel); });
    expect(wheel.defaultPrevented).toBe(true);
    await sleep(60);
    const zoomedIn = micrometresPerPixel();
    expect(zoomedIn).toBeLessThan(before);
    expect(zoomedIn).toBeCloseTo(before / Math.exp(0.15), 1); // 100 wheel units zoom in by exp(0.15)
    // About the pointer: the layout point that was under it still is.
    expect(under()[0]).toBeCloseTo(anchor[0], 1);
    expect(under()[1]).toBeCloseTo(anchor[1], 1);
    const out = new WheelEvent("wheel", { deltaY: 400, clientX: 100, clientY: 100, bubbles: true, cancelable: true });
    await act(async () => { canvas.dispatchEvent(out); });
    await sleep(60);
    // UI-12: the old check (> before / 2) held even when zooming out did nothing at all. Zooming out must
    // zoom out from where the zoom-in left the drawing, by the step the wheel units ask for.
    const zoomedOut = micrometresPerPixel();
    expect(zoomedOut).toBeGreaterThan(zoomedIn);
    expect(zoomedOut).toBeCloseTo(zoomedIn / Math.exp(-0.6), 1);
    expect(under()[0]).toBeCloseTo(anchor[0], 1);
    expect(under()[1]).toBeCloseTo(anchor[1], 1);
    await pause();
  });

  it("carries the layout along with the pointer while dragging, and fits on double-click", async () => {
    const client = fakeClient();
    await render({ client });
    const canvas = host().querySelector("canvas")!;
    const fire = (type: string, x: number, y: number) => act(async () => { canvas.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, button: 0 })); });
    await fire("pointermove", 100, 100);
    await sleep(60);
    expect(status()).toContain("Pointer x -12.50 µm, y 78.41 µm");
    await fire("pointerdown", 100, 100);
    expect(canvas.dataset.dragging).toBe("true");
    await fire("pointermove", 160, 100); // drag 60 px to the right
    await sleep(60);
    expect(status()).toContain("Pointer x -12.50 µm, y 78.41 µm"); // the same layout point is under the pointer now
    await fire("pointerup", 160, 100);
    expect(canvas.dataset.dragging).toBeUndefined();
    await fire("pointermove", 100, 100);
    await sleep(60);
    expect(status()).toContain("Pointer x -29.55 µm, y 78.41 µm"); // the view really moved
    await act(async () => { canvas.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
    await fire("pointermove", 100, 100);
    await sleep(60);
    expect(status()).toContain("Pointer x -12.50 µm, y 78.41 µm"); // fitted again
    await pause();
  });

  it("names the layers under the pointer", async () => {
    await render();
    const canvas = host().querySelector("canvas")!;
    // layout (30, 12) is inside the met1 box [10,10,40,14]; screen x = 320 + (30 - 50) * 3.52, y = 200 - (12 - 50) * 3.52
    await act(async () => { canvas.dispatchEvent(new MouseEvent("pointermove", { clientX: 249.6, clientY: 333.76, bubbles: true })); });
    await sleep(60);
    expect(status()).toContain("met1.drawing");
    // React derives onPointerLeave from pointerout: the pointer leaves the canvas for nowhere.
    await act(async () => { canvas.dispatchEvent(new MouseEvent("pointerout", { bubbles: true, relatedTarget: null })); });
    await sleep(60);
    expect(status()).toContain("Pointer: move over the layout");
  });

  it("has the zoom and fit buttons on the toolbar", async () => {
    await render();
    const fitted = micrometresPerPixel();
    await act(async () => { labelled("Zoom in").click(); });
    await sleep(60);
    expect(micrometresPerPixel()).toBeLessThan(fitted);
    await act(async () => { labelled("Zoom out").click(); });
    await act(async () => { labelled("Zoom out").click(); });
    await sleep(60);
    expect(micrometresPerPixel()).toBeGreaterThan(fitted);
    await act(async () => { labelled("Fit layout to the window").click(); });
    await sleep(60);
    expect(micrometresPerPixel()).toBeCloseTo(fitted, 2);
    await pause();
  });

  it("keeps the native KLayout button, and omits it when there is no handler", async () => {
    const onOpenNative = vi.fn();
    await render({ onOpenNative });
    await act(async () => { button("Open KLayout").click(); });
    expect(onOpenNative).toHaveBeenCalledTimes(1);
    await act(async () => root!.unmount());
    root = null; document.body.innerHTML = "";
    await render();
    expect(host().textContent).not.toContain("native klayout");
  });

  it("explains itself when the canvas cannot draw", async () => {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);
    await render({ onOpenNative: vi.fn() });
    expect(host().textContent).toContain("cannot draw the layout canvas");
    expect(status()).toContain("0 shapes drawn"); // nothing was drawn, and it says so
    expect(layerNames()).toHaveLength(4);
  });

  it("handles an empty top cell", async () => {
    const client = fakeClient({ info: async () => info({ bboxUm: [1, 1, -1, -1], layers: [] }) });
    await render({ client });
    expect(status()).toContain("Die empty");
    expect(status()).toContain("The top cell has no shapes.");
    expect(client.window).not.toHaveBeenCalled();
    expect(host().textContent).toContain("This file has no layers.");
  });

  it("reloads when the file changes and ignores a response for the old file", async () => {
    const oldFile = deferred<GdsInfo>();
    const client = fakeClient({ info: (_descriptor, path) => (path.endsWith("old.gds") ? oldFile.promise : Promise.resolve(info({ file: "new.gds", top: "newtop" }))) });
    const node = document.createElement("div");
    document.body.append(node);
    root = createRoot(node);
    await act(async () => { root!.render(<GdsViewer descriptorPath={DESCRIPTOR} path="a/old.gds" client={client} />); });
    await act(async () => { root!.render(<GdsViewer descriptorPath={DESCRIPTOR} path="b/new.gds" client={client} />); });
    await settle();
    expect(client.info).toHaveBeenCalledTimes(2);
    expect(status()).toContain("Top cell newtop");
    await act(async () => { oldFile.resolve(info({ file: "old.gds", top: "oldtop" })); });
    await settle();
    expect(status()).toContain("Top cell newtop");
    expect(status()).not.toContain("oldtop");
  });

  it("does nothing after it is unmounted", async () => {
    const gate = deferred<GdsInfo>();
    const client = fakeClient({ info: () => gate.promise });
    await render({ client });
    await act(async () => root!.unmount());
    root = null;
    await act(async () => { gate.resolve(info()); });
    await settle();
    expect(client.window).not.toHaveBeenCalled();
  });

  it("aborts the window request it no longer needs, and shows no error for the abort (UI-09)", async () => {
    const signals: AbortSignal[] = [];
    const client = fakeClient({
      // a client that honours the signal, like fetch: an abort rejects the request
      window: (_descriptor, _path, _box, options) => new Promise<GdsWindow>((_resolve, reject) => {
        signals.push(options!.signal!);
        options!.signal!.addEventListener("abort", () => reject(Object.assign(new Error("The operation was aborted."), { name: "AbortError" })));
      }),
    });
    await render({ client });
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(false);
    await press("+"); // a new view: the request for the old one is worthless now
    await pause();
    expect(signals).toHaveLength(2);
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);
    expect(host().querySelector('[role="alert"]')).toBeNull(); // an aborted request is not an error
    await act(async () => root!.unmount());
    root = null;
    expect(signals[1].aborted).toBe(true); // closing the viewer stops the request still on its way
  });

  it("does not abort a request that has answered", async () => {
    const signals: AbortSignal[] = [];
    const client = fakeClient({ window: async (_descriptor, _path, box, options) => { signals.push(options!.signal!); return windowOf({ windowUm: box }); } });
    await render({ client });
    await act(async () => root!.unmount());
    root = null;
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(false);
  });

  it("aborts a request that a window already held has made unnecessary", async () => {
    const signals: AbortSignal[] = [];
    const slow = deferred<GdsWindow>();
    let calls = 0;
    const client = fakeClient({ window: (_descriptor, _path, box, options) => { signals.push(options!.signal!); return calls++ === 0 ? Promise.resolve(windowOf({ windowUm: box })) : slow.promise; } });
    await render({ client });
    await press("+"); await pause(); // finer detail: a second request is on its way
    expect(signals).toHaveLength(2);
    await press("-"); await press("-"); await pause(); // back inside the first window: nothing more is needed
    expect(signals[1].aborted).toBe(true);
  });

  it("asks for cell outlines only while they are on, and says when they are incomplete (UI-10)", async () => {
    const client = fakeClient({
      window: async (_descriptor, _path, box, options) => windowOf({ windowUm: box, minSizeUm: options?.minSize ?? 0, instancesTruncated: options?.cells === true }),
    });
    await render({ client });
    expect(client.window.mock.calls[0][3]!.cells).toBeUndefined();
    expect(status()).not.toContain("Cell outlines are incomplete");
    await act(async () => { button("Cell outlines").click(); });
    await settle();
    expect(client.window.mock.calls.at(-1)![3]!.cells).toBe(true);
    expect(status()).toContain("Cell outlines are incomplete");
    expect(status()).toContain("Zoom in to outline the rest");
    await press("+"); // later windows keep asking for them while the toggle is on
    await pause();
    expect(client.window.mock.calls.at(-1)![3]!.cells).toBe(true);
    await act(async () => { button("Cell outlines").click(); });
    expect(status()).not.toContain("Cell outlines are incomplete");
    await press("+");
    await pause();
    expect(client.window.mock.calls.at(-1)![3]!.cells).toBeUndefined();
  });

  it("keeps the pointer readout in a row of its own, last in the bar, so its text cannot change the bar's height (UI-08)", async () => {
    await render();
    const canvas = host().querySelector("canvas")!;
    const bar = host().querySelector(".gds-status")!;
    const pointer = bar.querySelector(".gds-pointer")!;
    expect(bar.lastElementChild).toBe(pointer);
    expect(pointer.textContent).toBe("Pointer: move over the layout");
    const others = () => [...bar.querySelectorAll(":scope > :not(.gds-pointer)")].map((item) => item.textContent);
    const resting = others();
    await act(async () => { canvas.dispatchEvent(new MouseEvent("pointermove", { clientX: 249.6, clientY: 333.76, bubbles: true })); });
    await sleep(60);
    expect(pointer.textContent).toContain("Pointer x");
    expect(pointer.textContent).toContain("met1.drawing"); // the long form, with the layers under the pointer
    expect(pointer.getAttribute("title")).toBe(pointer.textContent); // clipped on one line, whole in the tooltip
    expect(others()).toEqual(resting); // nothing else in the bar moves with the pointer
    expect(bar.querySelector(".gds-updating")).not.toBeNull(); // its width is reserved whether or not a request is on its way
  });

  it("calls the daemon API by default", async () => {
    vi.mocked(api.gdsInfo).mockResolvedValue(info());
    vi.mocked(api.gdsWindow).mockResolvedValue(windowOf());
    const node = document.createElement("div");
    document.body.append(node);
    root = createRoot(node);
    await act(async () => { root!.render(<GdsViewer descriptorPath={DESCRIPTOR} path={PATH} />); });
    await settle();
    expect(api.gdsInfo).toHaveBeenCalledWith(DESCRIPTOR, PATH, undefined);
    expect(api.gdsWindow).toHaveBeenCalledWith(DESCRIPTOR, PATH, expect.any(Array), expect.objectContaining({ maxShapes: 120000 }));
    expect(layerNames()).toHaveLength(4);
  });

  it("says that a layer shown alone is blank because its shapes are under a pixel", async () => {
    // What the daemon answers for a layer of contacts at the fitted view: no shape, only the count.
    const contacts = { key: "69/20", layer: 69, datatype: 20, boxes: [], polygons: [], skippedSmall: 1714 };
    const client = fakeClient({ window: async (_descriptor, _path, box, options) => windowOf({
      windowUm: box, minSizeUm: options?.minSize ?? 0, layers: [...windowOf().layers, contacts] }) });
    await render({ client });
    expect(status()).toContain("1,721 shapes under a pixel are skipped at this zoom; 1 shown layer has nothing larger and is blank.");
    await act(async () => { button("None").click(); });
    expect(status()).not.toContain("under a pixel");
    await act(async () => { checkbox("met2.drawing (69/20)").click(); });
    expect(status()).toContain("0 shapes drawn");
    expect(status()).toContain("1,714 shapes under a pixel are skipped at this zoom; 1 shown layer has nothing larger and is blank. Zoom in to see them.");
  });

  it("shows how long a piece of the drawing is, and changes it with the zoom", async () => {
    await render();
    const bar = () => host().querySelector<HTMLElement>(".gds-stage .gds-scale");
    expect(bar()!.textContent).toBe("20 µm");
    expect(parseFloat(bar()!.style.width)).toBeCloseTo(70.4, 1); // 640 x 400, 100 um in 352 px
    expect(bar()!.getAttribute("aria-hidden")).toBe("true"); // the line below says the scale in words
    for (let n = 0; n < 4; n++) await press("+");
    await sleep(60);
    expect(bar()!.textContent).toBe("5 µm");
  });

  it("has no scale bar without a drawing", async () => {
    const gate = deferred<GdsInfo>();
    await render({ client: fakeClient({ info: () => gate.promise }) });
    expect(host().querySelector(".gds-scale")).toBeNull();
    await act(async () => { gate.resolve(info({ layers: [], bboxUm: [0, 0, 0, 0] })); });
    expect(host().querySelector(".gds-scale")).toBeNull();
  });
});

describe("what a caller of the GDS viewer can ask for", () => {
  const again = (props: Partial<Props>, all: Props) => act(async () => { root!.render(<GdsViewer {...all} {...props} />); });
  const area = (call: Parameters<GdsClient["window"]>) => call[2].map((value) => Math.round(value * 100) / 100);
  const last = (client: ReturnType<typeof fakeClient>) => client.window.mock.calls.at(-1)!;

  it("another revision of the same file keeps the view and the hidden layers, and shows a new layer", async () => {
    const extra = { layer: 70, datatype: 20, key: "70/20", name: "met3.drawing", color: "#123456", shapes: 1 };
    let content = info();
    const client = fakeClient({ info: async () => content });
    const all = await render({ client, revision: "1" });
    expect([client.info.mock.calls.length, client.window.mock.calls.length]).toEqual([1, 1]);
    await press("+"); await press("ArrowRight");
    await act(async () => { checkbox("met2.drawing (69/20)").click(); });
    await pause();
    const scale = micrometresPerPixel(), seen = area(last(client)), asked = client.window.mock.calls.length;
    content = info({ bboxUm: [0, 0, 300, 300], layers: [...info().layers, extra] });
    const gate = deferred<GdsWindow>();
    client.window.mockImplementationOnce(() => gate.promise);
    await again({ revision: "2" }, all);
    await settle();
    expect(client.info).toHaveBeenCalledTimes(2);
    expect(client.window).toHaveBeenCalledTimes(asked + 1);
    expect(area(last(client))).toEqual(seen);
    // Until the new shapes are there the old ones stay, and no word covers them.
    expect(host().querySelector(".gds-overlay")).toBeNull();
    expect(status()).toContain("4 shapes drawn");
    expect(status()).toContain("Updating…");
    await act(async () => { gate.resolve(windowOf({ windowUm: last(client)[2], minSizeUm: 0.1, layers: [windowOf().layers[0]!] })); });
    expect(status()).toContain("2 shapes drawn");
    expect(status()).toContain("Die 300 × 300 µm");
    expect(status()).not.toContain("Updating…");
    expect(micrometresPerPixel()).toBe(scale);
    expect(checkbox("met2.drawing (69/20)").checked).toBe(false);
    expect(checkbox("met1.drawing (68/20)").checked).toBe(true);
    expect(checkbox("met3.drawing (70/20)").checked).toBe(true);
  });

  it("another revision fits again while the whole layout is shown", async () => {
    let content = info();
    const client = fakeClient({ info: async () => content });
    const all = await render({ client, revision: "1" });
    content = info({ bboxUm: [0, 0, 200, 200] });
    await again({ revision: "2" }, all);
    await settle();
    expect(micrometresPerPixel()).toBe(0.57); // 200 um in 352 px
  });

  it.each([["with shapes", info()], ["empty by now", info({ layers: [], bboxUm: [0, 0, 0, 0] })]])("may be moved while the file is read again, %s", async (_name, next) => {
    let content: Promise<GdsInfo> = Promise.resolve(info());
    const client = fakeClient({ info: () => content });
    const all = await render({ client, revision: "1" });
    const gate = deferred<GdsInfo>(), late = deferred<GdsWindow>();
    content = gate.promise;
    await again({ revision: "2" }, all);
    expect(status()).toContain("Updating…");
    client.window.mockImplementationOnce(() => late.promise);
    for (let n = 0; n < 4; n++) await press("ArrowRight");
    await act(async () => { checkbox("diff.drawing (65/20)").click(); });
    await pause();
    const moved = area(last(client)), signal = last(client)[3]!.signal!;
    await act(async () => { gate.resolve(next); });
    expect(signal.aborted).toBe(true);
    expect(area(last(client))).toEqual(moved);
    await act(async () => { late.reject(new Error("aborted")); });
    expect(host().querySelector('[role="alert"]')).toBeNull();
    if (next.layers.length) expect(checkbox("diff.drawing (65/20)").checked).toBe(false);
    expect(status()).not.toContain("Updating…");
  });

  it("another revision without shapes leaves nothing of the old one", async () => {
    let content = info();
    const client = fakeClient({ info: async () => content });
    const all = await render({ client, revision: "1" });
    content = info({ layers: [], bboxUm: [0, 0, 0, 0] });
    await again({ revision: "2" }, all);
    await settle();
    expect(status()).toContain("0 shapes drawn");
    expect(status()).toContain("The top cell has no shapes.");
    expect(status()).not.toContain("Updating…");
    expect(host().querySelector(".gds-scale")).toBeNull();
  });

  it("a revision that cannot be read says so, and Retry keeps the view", async () => {
    let broken = false;
    const client = fakeClient({ info: async () => { if (broken) throw new Error("The file is being written."); return info(); } });
    const all = await render({ client, revision: "1" });
    await press("+");
    await pause();
    const scale = micrometresPerPixel();
    broken = true;
    await again({ revision: "2" }, all);
    await settle();
    expect(host().querySelector('[role="alert"]')!.textContent).toContain("The file is being written.");
    expect(host().querySelector('[aria-busy="true"]')).toBeNull();
    broken = false;
    await act(async () => { button("Retry").click(); });
    await settle();
    expect(host().querySelector('[role="alert"]')).toBeNull();
    expect(micrometresPerPixel()).toBe(scale);
  });

  it("Refresh keeps the view too", async () => {
    const client = fakeClient();
    await render({ client, refresh: true });
    await press("+");
    await pause();
    const scale = micrometresPerPixel();
    await act(async () => { labelled("Refresh").click(); });
    await settle();
    expect(client.info).toHaveBeenCalledTimes(2);
    expect(micrometresPerPixel()).toBe(scale);
  });

  it("another file starts new, whatever its revision", async () => {
    const client = fakeClient();
    const all = await render({ client, revision: "1" });
    await press("+");
    await act(async () => { checkbox("met2.drawing (69/20)").click(); });
    await again({ path: "b/other.gds", revision: "2" }, all);
    await settle();
    expect(client.info).toHaveBeenCalledTimes(2);
    expect(micrometresPerPixel()).toBe(0.28);
    expect(checkbox("met2.drawing (69/20)").checked).toBe(true);
  });

  it("a new focus moves the view to its place, once", async () => {
    const client = fakeClient();
    const all = await render({ client });
    const box: [number, number, number, number] = [50, 50, 60, 52];
    await again({ focus: { box, id: 1 } }, all);
    await pause();
    const [x0, y0, x1, y1] = area(last(client));
    expect([(x0! + x1!) / 2, (y0! + y1!) / 2]).toEqual([55, 51]);
    const near = micrometresPerPixel();
    expect(near).toBeLessThan(0.1);
    await press("0");
    await sleep(60);
    await again({ focus: { box, id: 1 } }, all); // the same wish again, as after any other change of the caller
    await sleep(60);
    expect(micrometresPerPixel()).toBe(0.28);
    await again({ focus: { box, id: 2 } }, all);
    await sleep(60);
    expect(micrometresPerPixel()).toBe(near);
  });

  it("a focus from the start is the first view, asked for once", async () => {
    const client = fakeClient();
    await render({ client, focus: { box: [50, 50, 60, 52], id: 1 } });
    await pause();
    expect(client.window).toHaveBeenCalledTimes(1);
    expect(micrometresPerPixel()).toBeLessThan(0.1);
    await press("0"); // and Fit still shows the whole layout
    await sleep(60);
    expect(micrometresPerPixel()).toBe(0.28);
  });

  it("a focus waits for a file that opens only at the second try, and does not follow to another file", async () => {
    let broken = true;
    const client = fakeClient({ info: async () => { if (broken) throw new Error("busy"); return info(); } });
    const all = await render({ client, focus: { box: [50, 50, 60, 52], id: 1 } });
    broken = false;
    await act(async () => { button("Retry").click(); });
    await settle();
    expect(micrometresPerPixel()).toBeLessThan(0.1);
    broken = true;
    await again({ focus: { box: [1, 1, 2, 2], id: 2 }, path: "b/broken.gds" }, all);
    await settle();
    broken = false;
    await again({ focus: { box: [1, 1, 2, 2], id: 2 }, path: "b/other.gds" }, all);
    await settle();
    expect(micrometresPerPixel()).toBe(0.28);
  });

  it("outlines with a name of their own are on from the start and are called by it", async () => {
    const client = fakeClient({ window: async (_descriptor, _path, box, options) => windowOf({ windowUm: box, minSizeUm: options?.minSize ?? 0, instancesTruncated: true }) });
    await render({ client, outlines: "Device names" });
    expect(client.window).toHaveBeenCalledTimes(1);
    expect(last(client)[3]!.cells).toBe(true);
    expect(button("Device names").getAttribute("aria-pressed")).toBe("true");
    expect(context.log.filter((call) => call.fn === "fillText").map((call) => call.args[0])).toContain("inv_1");
    expect(status()).toContain("Device names are incomplete");
    expect(host().textContent + button("Device names").title).not.toMatch(/cell outlines|more cells/i);
    context.reset();
    await act(async () => { button("Device names").click(); });
    expect(button("Device names").getAttribute("aria-pressed")).toBe("false");
    expect(context.count("fillText")).toBe(0);
  });

  it("shows the picture of the build until the first shapes are there, and moves it with the view", async () => {
    const pictures: { src: string; width: number; height: number; onload: null | (() => void) }[] = [];
    vi.stubGlobal("Image", class { src = ""; width = 1200; height = 900; onload = null; constructor() { pictures.push(this); } });
    const gate = deferred<GdsWindow>();
    const client = fakeClient({ window: () => gate.promise });
    await render({ client, preview: "http://service/layout-preview.png" });
    expect(pictures.map((one) => one.src)).toEqual(["http://service/layout-preview.png"]);
    expect(host().textContent).toContain("Loading shapes…");
    await act(async () => { pictures[0].onload!(); });
    await pause();
    const drawn = () => context.log.filter((call) => call.fn === "drawImage").map((call) => call.args);
    // The layout of 100 by 100 µm fills the height of the picture but for 2.5 % at both ends, and 352 of the 400 px of the view.
    expect(drawn().at(-1)!.slice(1).map((value) => Math.round(value as number))).toEqual([171, 21, 857, 857, 144, 24, 352, 352]);
    expect(host().textContent).toContain("Picture from the build. Loading the shapes…");
    expect(status()).toContain("0 shapes drawn"); // a picture is not a shape
    await press("+");
    await pause();
    expect(drawn().at(-1)!.slice(7).map((value) => Math.round(value as number))).toEqual([528, 528]);
    context.reset();
    await act(async () => { gate.resolve(windowOf()); });
    await press("ArrowLeft");
    await pause();
    expect(drawn()).toEqual([]);
    expect(host().textContent).not.toContain("Picture from the build");
    vi.unstubAllGlobals();
  });

  it("keeps the shapes it has, larger, while those of the next zoom step are on their way", async () => {
    let answers = 0;
    const client = fakeClient({ window: () => (answers++ ? new Promise(() => {}) : Promise.resolve(windowOf({ drawnSizeUm: 4 }))) });
    await render({ client });
    const widest = () => Math.max(...context.log.filter((call) => call.fn === "fillRect").map((call) => call.args[2] as number));
    const before = widest();
    context.reset();
    await press("+");
    await pause();
    expect(status()).toContain("Updating…");
    expect(widest() / before).toBeCloseTo(1.5, 2);
  });
});
