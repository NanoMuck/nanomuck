// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { INVALIDATION_KINDS, PALETTE_KEYS, PALETTE_VARIABLES } from "../render/contract";
import { backingSizeFor, createCanvasLayer, manageVisibility, observeSize, scheduleFrame, watchVisibility, type CanvasContextHost } from "../render/frame";
import { FALLBACK_PALETTE, MEDIA_FORCED_COLORS, isForcedColors, observeTheme, readFont, readPalette, samePalette } from "../render/palette";
import { RecordingContext, fakeFrames } from "./render-support";
import { crisp, lineWidthFor, snapToDevice } from "../view/layout";

// W3a (PRF-02): the scheduler coalesces and an idle viewer draws nothing; the backing store comes from the device box or
// round(css * dpr); contextlost waits for contextrestored; a hidden document stops drawing and releases its canvases; the
// palette reader falls back to system colours; the theme observer reports data-theme, forced-colors and contrast.

describe("W3a-PRF-02 frame scheduler", () => {
  it("W3a-PRF-02: any number of invalidations before the frame make one frame with every kind", () => {
    const frames = fakeFrames();
    const seen: string[][] = [];
    const scheduler = scheduleFrame((kinds, info) => seen.push([info.frame.toString(), ...[...kinds].sort()]), frames.env);
    expect(frames.queued).toBe(0);
    scheduler.invalidate("rows");
    scheduler.invalidate("time", "cursor");
    scheduler.invalidate("rows");
    expect(frames.queued).toBe(1);
    expect(scheduler.pending).toBe(true);
    expect(frames.flush()).toBe(1);
    expect(seen).toEqual([["1", "cursor", "rows", "time"]]);
    expect(scheduler.pending).toBe(false);
    expect(frames.queued).toBe(0);
    // Idle: nothing is drawn and nothing is requested.
    expect(frames.flush()).toBe(0);
    expect(scheduler.frames).toBe(1);
  });

  it("W3a-PRF-02: an invalidation made while a frame draws asks for the next frame, not for a loop inside this one", () => {
    const frames = fakeFrames();
    let draws = 0;
    const scheduler = scheduleFrame((kinds) => { draws++; if (kinds.has("rows")) scheduler.invalidate("cursor"); }, frames.env);
    scheduler.invalidate("rows");
    frames.flush();
    expect(draws).toBe(1);
    expect(frames.queued).toBe(1);
    frames.flush();
    expect(draws).toBe(2);
    expect(frames.queued).toBe(0);
  });

  it("W3a-PRF-02: a suspended scheduler (a hidden document) cancels its frame, keeps what was invalidated and redraws everything on resume", () => {
    const frames = fakeFrames();
    const seen: string[][] = [];
    const scheduler = scheduleFrame((kinds) => seen.push([...kinds].sort()), frames.env);
    scheduler.invalidate("rows");
    scheduler.suspend();
    expect(frames.cancelled).toBe(1);
    expect(frames.queued).toBe(0);
    scheduler.invalidate("cursor");
    expect(frames.queued).toBe(0);
    expect(scheduler.suspended).toBe(true);
    scheduler.resume();
    expect(frames.flush()).toBe(1);
    expect(seen).toEqual([[...INVALIDATION_KINDS].sort()]);
    scheduler.resume();   // not suspended: nothing
    expect(frames.queued).toBe(0);
  });

  it("W3a-PRF-02: a disposed scheduler draws nothing more", () => {
    const frames = fakeFrames();
    let draws = 0;
    const scheduler = scheduleFrame(() => { draws++; }, frames.env);
    scheduler.invalidate("rows");
    scheduler.dispose();
    expect(frames.flush()).toBe(0);
    scheduler.invalidate("rows");
    scheduler.resume();
    expect(frames.queued).toBe(0);
    expect(draws).toBe(0);
  });
});

describe("W3a-PRF-02 canvas size and layers", () => {
  it("W3a-PRF-02: the backing store is round(css * dpr) at 1, 1.25, 1.5 and 2, and the device box wins when the browser reports one that agrees", () => {
    for (const dpr of [1, 1.25, 1.5, 2]) {
      const size = backingSizeFor(801.6, 300.4, dpr);
      expect(size.width).toBe(Math.round(801.6 * dpr));
      expect(size.height).toBe(Math.round(300.4 * dpr));
      expect(size.scaleX * size.cssWidth).toBeCloseTo(size.width, 9);
    }
    const boxed = backingSizeFor(801.6, 300.4, 1.25, { inlineSize: 1003, blockSize: 376 });
    expect(boxed.width).toBe(1003);
    expect(boxed.height).toBe(376);
    expect(boxed.scaleX).toBeCloseTo(1003 / 801.6, 12);
    // A box that disagrees with the ratio (an emulated ratio reports the CSS size) is ignored.
    const odd = backingSizeFor(800, 260, 1.25, { inlineSize: 800, blockSize: 260 });
    expect([odd.width, odd.height]).toEqual([1000, 325]);
    const none = backingSizeFor(0, 100, 2);
    expect(none.width).toBe(0);
    expect(none.height).toBe(200);
    expect(backingSizeFor(10, 10, Number.NaN).width).toBe(10);
  });

  it("W3a-PRF-02: a hairline is one device pixel at every ratio, centred on the pixel, and widths snap to whole device pixels", () => {
    for (const dpr of [1, 1.25, 1.5, 2, 3]) {
      expect(lineWidthFor(dpr) * dpr).toBeCloseTo(1, 12);
      const x = crisp(40.37, dpr, lineWidthFor(dpr));
      expect(x * dpr - Math.floor(x * dpr), `ratio ${dpr}`).toBeCloseTo(0.5, 9);
      expect(snapToDevice(10.3, dpr) * dpr).toBeCloseTo(Math.round(10.3 * dpr), 9);
    }
    expect(lineWidthFor(1.25)).toBeCloseTo(0.8, 12);
    expect(lineWidthFor(2, 2)).toBe(2);
    expect(lineWidthFor(1.5, 1.5) * 1.5).toBe(2);
    expect(crisp(40, 1.25, 0.8)).toBeCloseTo(40.4, 12);   // device pixel 50
    expect(crisp(10, 1, 2)).toBe(10);                      // an even width is centred on the pixel boundary
  });

  function fakeCanvas(): CanvasContextHost & { fire(type: string): Event; listeners: Map<string, ((event: Event) => void)[]> } {
    const listeners = new Map<string, ((event: Event) => void)[]>();
    return {
      width: 300, height: 150, listeners,
      addEventListener(type, listener) { listeners.set(type, [...(listeners.get(type) ?? []), listener]); },
      removeEventListener(type, listener) { listeners.set(type, (listeners.get(type) ?? []).filter((l) => l !== listener)); },
      fire(type) { const event = new Event(type, { cancelable: true }); for (const l of listeners.get(type) ?? []) l(event); return event; },
    };
  }

  it("W3a-PRF-02: a layer sets the backing store only when it changed, scales the context once per frame and answers contextlost by waiting", () => {
    const canvas = fakeCanvas();
    const ctx = new RecordingContext();
    let lost = 0;
    let restored = 0;
    const layer = createCanvasLayer(canvas, { getContext: () => ctx, onContextLost: () => { lost++; }, onContextRestored: () => { restored++; } });
    expect(layer.context()).toBeNull();
    const size = backingSizeFor(800, 200, 1.25);
    expect(layer.resize(size)).toBe(true);
    expect([canvas.width, canvas.height]).toEqual([1000, 250]);
    canvas.width = 1000;
    expect(layer.resize(backingSizeFor(800, 200, 1.25))).toBe(false);
    expect(layer.context()).toBe(ctx);
    expect(ctx.ops("setTransform").pop()!.args).toEqual([1.25, 0, 0, 1.25, 0, 0]);
    // contextlost: the default is prevented (or the browser never restores), nothing draws, then it restores.
    const event = canvas.fire("contextlost");
    expect(event.defaultPrevented).toBe(true);
    expect(layer.lost).toBe(true);
    expect(layer.context()).toBeNull();
    expect(lost).toBe(1);
    canvas.fire("contextrestored");
    expect(layer.lost).toBe(false);
    expect(restored).toBe(1);
    expect(layer.context()).toBe(ctx);
    layer.dispose();
    expect(canvas.listeners.get("contextlost")).toEqual([]);
  });

  it("W3a-PRF-02: releasing a layer gives the backing store back, and a resize brings it back", () => {
    const canvas = fakeCanvas();
    const layer = createCanvasLayer(canvas, { getContext: () => new RecordingContext() });
    layer.resize(backingSizeFor(400, 100, 2));
    expect(canvas.width).toBe(800);
    layer.release();
    expect([canvas.width, canvas.height]).toEqual([0, 0]);
    expect(layer.released).toBe(true);
    expect(layer.context()).toBeNull();
    expect(layer.resize(backingSizeFor(400, 100, 2))).toBe(true);
    expect(canvas.width).toBe(800);
    expect(layer.released).toBe(false);
    expect(layer.context()).not.toBeNull();
    expect(layer.resize(backingSizeFor(0, 100, 2))).toBe(true);
    expect(layer.released).toBe(true);
  });

  it("W3a-PRF-02: a hidden document is reported both ways", () => {
    let hidden = false;
    const listeners: (() => void)[] = [];
    const doc = { get hidden() { return hidden; }, addEventListener: (_: string, l: () => void) => { listeners.push(l); }, removeEventListener: (_: string, l: () => void) => { listeners.splice(listeners.indexOf(l), 1); } };
    const seen: boolean[] = [];
    const stop = watchVisibility((visible) => seen.push(visible), doc as unknown as Document);
    hidden = true; listeners.forEach((l) => l());
    hidden = false; listeners.forEach((l) => l());
    expect(seen).toEqual([false, true]);
    stop();
    expect(listeners).toHaveLength(0);
  });

  it("W3a-PRF-02: observeSize reports the device box when there is one, else the content box and the ratio, and reports again when only the ratio changes", () => {
    let callback: ((entries: unknown[]) => void) | null = null;
    const observed: unknown[] = [];
    let disconnected = 0;
    class FakeObserver {
      constructor(cb: (entries: unknown[]) => void) { callback = cb; }
      observe(_target: unknown, options?: unknown) { observed.push(options); }
      disconnect() { disconnected++; }
    }
    let ratio = 1.25;
    let resize: (() => void) | null = null;
    const sizes: { w: number; h: number; cw: number }[] = [];
    const stop = observeSize({} as Element, (s) => sizes.push({ w: s.width, h: s.height, cw: s.cssWidth }), {
      ResizeObserver: FakeObserver as never, devicePixelRatio: () => ratio, addResizeListener: (l) => { resize = l; return () => { resize = null; }; },
    });
    expect(observed).toEqual([{ box: "device-pixel-content-box" }]);
    callback!([{ contentBoxSize: [{ inlineSize: 800.4, blockSize: 200 }], contentRect: { width: 800.4, height: 200 }, devicePixelContentBoxSize: [{ inlineSize: 1001, blockSize: 250 }] }]);
    expect(sizes).toEqual([{ w: 1001, h: 250, cw: 800.4 }]);
    callback!([{ contentBoxSize: [{ inlineSize: 800.4, blockSize: 200 }], contentRect: { width: 800.4, height: 200 }, devicePixelContentBoxSize: [{ inlineSize: 1001, blockSize: 250 }] }]);
    expect(sizes).toHaveLength(1);   // nothing changed
    callback!([{ contentBoxSize: undefined, contentRect: { width: 400, height: 100 } }]);
    expect(sizes[1]).toEqual({ w: 500, h: 125, cw: 400 });
    ratio = 1.5;
    resize!();
    expect(sizes[2]).toEqual({ w: 600, h: 150, cw: 400 });
    stop();
    expect(disconnected).toBe(1);
    expect(resize).toBeNull();
  });
});

describe("W3a-PRF-02 palette and theme", () => {
  const style = (values: Record<string, string>) => ({ getPropertyValue: (name: string) => values[name] ?? "" });

  it("W3a-PRF-02: readPalette reads every --wave-* variable, trims it and falls back to a system colour when it is missing", () => {
    const values: Record<string, string> = {};
    for (const key of PALETTE_KEYS) values[PALETTE_VARIABLES[key]] = `  v-${key} `;
    const palette = readPalette(style(values));
    for (const key of PALETTE_KEYS) expect(palette[key]).toBe(`v-${key}`);
    const partial = readPalette(style({ "--wave-bg": "x1" }));
    expect(partial.bg).toBe("x1");
    expect(partial.text).toBe(FALLBACK_PALETTE.text);
    expect(readPalette(null)).toEqual(FALLBACK_PALETTE);
    expect(samePalette(palette, palette)).toBe(true);
    expect(samePalette(palette, partial)).toBe(false);
    // The fallback is system colours only: nothing in it is a literal colour.
    for (const key of PALETTE_KEYS) expect(FALLBACK_PALETTE[key]).toMatch(/^[A-Z][A-Za-z]+$/);
  });

  it("W3a-PRF-02: the font comes from --font-ui, --font-mono and --fs-body", () => {
    expect(readFont(style({ "--font-ui": "Seg, sans-serif", "--font-mono": "Cascadia, monospace", "--fs-body": "13px" }))).toEqual({ ui: "Seg, sans-serif", mono: "Cascadia, monospace", size: 13 });
    expect(readFont(style({ "--fs-body": "0.875rem" })).size).toBe(14);
    expect(readFont(null)).toEqual({ ui: "sans-serif", mono: "monospace", size: 13 });
  });

  it("W3a-PRF-02: observeTheme reports data-theme, forced-colors, contrast and colour scheme changes, and stops", async () => {
    const listeners = new Map<string, () => void>();
    const media = (query: string) => ({
      matches: query === MEDIA_FORCED_COLORS,
      addEventListener: (_: "change", l: () => void) => { listeners.set(query, l); },
      removeEventListener: (_: "change", l: () => void) => { if (listeners.get(query) === l) listeners.delete(query); },
    });
    let changes = 0;
    const stop = observeTheme(() => { changes++; }, { matchMedia: media });
    expect(isForcedColors({ matchMedia: media })).toBe(true);
    expect(isForcedColors({ matchMedia: null })).toBe(false);
    expect([...listeners.keys()].sort()).toEqual(["(forced-colors: active)", "(prefers-color-scheme: dark)", "(prefers-contrast: more)"]);
    listeners.get("(forced-colors: active)")!();
    listeners.get("(prefers-contrast: more)")!();
    expect(changes).toBe(2);
    document.documentElement.setAttribute("data-theme", "contrast");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(changes).toBe(3);
    stop();
    expect(listeners.size).toBe(0);
    document.documentElement.setAttribute("data-theme", "dark");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(changes).toBe(3);
    document.documentElement.removeAttribute("data-theme");
  });

  it("observeTheme reports another colour family of the same theme", async () => {
    let changes = 0;
    const stop = observeTheme(() => { changes++; });
    document.documentElement.setAttribute("data-palette", "ocean");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(changes).toBe(1);
    stop();
    document.documentElement.removeAttribute("data-palette");
  });

  it("W3a-PRF-02: without matchMedia (jsdom) the observer still watches data-theme", async () => {
    let changes = 0;
    const stop = observeTheme(() => { changes++; });
    document.documentElement.setAttribute("data-theme", "light");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(changes).toBe(1);
    stop();
    document.documentElement.removeAttribute("data-theme");
  });
});

describe("W3a-PRF-02 a hidden document", () => {
  it("W3a-PRF-02: hiding stops the frames and releases both canvases; showing restores their size and draws one complete frame", () => {
    const makeCanvas = () => ({ width: 0, height: 0, addEventListener() {}, removeEventListener() {} }) as unknown as CanvasContextHost;
    const a = makeCanvas();
    const b = makeCanvas();
    const layers = [createCanvasLayer(a, { getContext: () => new RecordingContext() }), createCanvasLayer(b, { getContext: () => new RecordingContext() })];
    for (const layer of layers) layer.resize(backingSizeFor(800, 200, 1.25));
    const frames = fakeFrames();
    const seen: string[][] = [];
    const scheduler = scheduleFrame((kinds) => seen.push([...kinds].sort()), frames.env);
    let hidden = false;
    const listeners: (() => void)[] = [];
    const doc = { get hidden() { return hidden; }, addEventListener: (_: string, l: () => void) => { listeners.push(l); }, removeEventListener: (_: string, l: () => void) => { listeners.splice(listeners.indexOf(l), 1); } };
    const stop = manageVisibility(scheduler, layers, doc as unknown as Document);
    scheduler.invalidate("rows");
    hidden = true;
    listeners.forEach((l) => l());
    expect([a.width, a.height, b.width, b.height]).toEqual([0, 0, 0, 0]);
    expect(scheduler.suspended).toBe(true);
    expect(frames.queued).toBe(0);
    scheduler.invalidate("cursor");
    expect(frames.flush()).toBe(0);
    expect(layers.every((layer) => layer.context() === null)).toBe(true);
    hidden = false;
    listeners.forEach((l) => l());
    expect([a.width, a.height, b.width, b.height]).toEqual([1000, 250, 1000, 250]);
    expect(layers.every((layer) => layer.context() !== null)).toBe(true);
    expect(frames.flush()).toBe(1);
    expect(seen).toEqual([["cursor", "rows", "size", "theme", "time"]]);
    stop();
    expect(listeners).toHaveLength(0);
    expect(layers[0]!.restore()).toBe(false);   // not released: nothing to restore
  });
});
