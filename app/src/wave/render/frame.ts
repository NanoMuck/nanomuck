/**
 * The frame scheduler and the canvas plumbing (PRF-02; docs/WAVEFORM_V2.md 5.6).
 *
 *  - `scheduleFrame`: invalidations (`rows`, `time`, `cursor`, `theme`, `size`) coalesce into ONE `requestAnimationFrame`;
 *    an idle viewer draws nothing; a suspended one (hidden document) keeps what was invalidated and draws it on resume.
 *  - Canvas size: `backingSizeFor` takes the observer's `devicePixelContentBoxSize` when there is one (so a 1 px line is one
 *    device pixel at 125 % and 150 % too) and `round(css * dpr)` otherwise; `createCanvasLayer` sets the backing store only
 *    when it changed, scales the context once per frame, answers `contextlost` by waiting for `contextrestored`, and can give
 *    the backing store back (`release`), which is what a hidden document does.
 *  - `createGestureGovernor`: FMT-03's label rule. While a wheel or drag gesture runs and the last frame took longer than 12 ms,
 *    new labels are not drawn; they return 100 ms after the gesture pauses.
 *
 * Everything that touches the page (`requestAnimationFrame`, `ResizeObserver`, the document) is injectable, so the tests drive
 * the scheduler with a fake clock and a stub observer. Importing this module touches nothing.
 */
import { INVALIDATION_KINDS, type InvalidationKind } from "./contract";

// ---------------------------------------------------------------------------------------------------------------------
// Scheduler

export interface FrameEnv {
  requestFrame(callback: (time: number) => void): number;
  cancelFrame(handle: number): void;
  now(): number;
}

export function browserFrameEnv(): FrameEnv {
  return {
    requestFrame: (callback) => window.requestAnimationFrame(callback),
    cancelFrame: (handle) => window.cancelAnimationFrame(handle),
    now: () => performance.now(),
  };
}

export interface FrameInfo {
  /** Frames drawn so far, this one included (the `frames` of `data-wave-stats`). */
  frame: number;
  /** The `requestAnimationFrame` timestamp. */
  time: number;
}

/** Called once per frame with every kind invalidated since the last one. */
export type FrameCallback = (kinds: ReadonlySet<InvalidationKind>, info: FrameInfo) => void;

export interface FrameScheduler {
  /** Asks for a frame: any number of calls before it runs make one frame. */
  invalidate(...kinds: InvalidationKind[]): void;
  /** Stops drawing (a hidden document): the pending frame is cancelled and what was invalidated is kept. */
  suspend(): void;
  /** Draws again: everything is invalidated, because a hidden document missed resizes and theme changes. */
  resume(): void;
  readonly suspended: boolean;
  /** A frame is requested and has not run yet. */
  readonly pending: boolean;
  readonly frames: number;
  dispose(): void;
}

export function scheduleFrame(draw: FrameCallback, env?: FrameEnv): FrameScheduler {
  const clock = env ?? browserFrameEnv();
  let kinds = new Set<InvalidationKind>();
  let handle: number | null = null;
  let suspended = false;
  let disposed = false;
  let frames = 0;

  const run = (time: number): void => {
    handle = null;
    if (disposed || suspended || kinds.size === 0) return;
    const batch = kinds;
    kinds = new Set();
    frames++;
    draw(batch, { frame: frames, time });
  };
  const request = (): void => {
    if (handle === null && !suspended && !disposed && kinds.size > 0) handle = clock.requestFrame(run);
  };
  return {
    invalidate(...which) {
      if (disposed) return;
      for (const kind of which) kinds.add(kind);
      request();
    },
    suspend() {
      suspended = true;
      if (handle !== null) { clock.cancelFrame(handle); handle = null; }
    },
    resume() {
      if (!suspended || disposed) return;
      suspended = false;
      for (const kind of INVALIDATION_KINDS) kinds.add(kind);
      request();
    },
    get suspended() { return suspended; },
    get pending() { return handle !== null; },
    get frames() { return frames; },
    dispose() {
      disposed = true;
      suspended = true;
      if (handle !== null) { clock.cancelFrame(handle); handle = null; }
      kinds.clear();
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Canvas size

/** One entry of `ResizeObserverEntry.devicePixelContentBoxSize`. */
export interface DeviceBox {
  inlineSize: number;
  blockSize: number;
}

export interface BackingSize {
  /** The layout size in CSS px (what the draw functions call width and height). */
  cssWidth: number;
  cssHeight: number;
  /** The backing store in device px. */
  width: number;
  height: number;
  /** Device px per CSS px, so the context is scaled once: `setTransform(scaleX, 0, 0, scaleY, 0, 0)`. */
  scaleX: number;
  scaleY: number;
}

/**
 * The backing store of a canvas laid out `cssWidth` by `cssHeight` CSS px at ratio `dpr`: the observer's
 * `devicePixelContentBoxSize` when the browser reports one that agrees with the ratio (it is the exact device size the
 * compositor will paint, so the canvas is never resampled), `round(css * dpr)` otherwise. A zero size is a released canvas.
 */
export function backingSizeFor(cssWidth: number, cssHeight: number, dpr: number, box?: DeviceBox | null): BackingSize {
  const ratio = dpr > 0 && Number.isFinite(dpr) ? dpr : 1;
  const w = Math.max(0, cssWidth);
  const h = Math.max(0, cssHeight);
  // The box is trusted while it agrees with the ratio to within a couple of device px (it differs from `css * dpr` by the
  // rounding of the element's position); a box that does not (an emulated ratio, an odd zoom) gives way to `round(css * dpr)`.
  const trusted = box !== null && box !== undefined && Math.abs(box.inlineSize - w * ratio) <= 2 && Math.abs(box.blockSize - h * ratio) <= 2;
  const width = w === 0 ? 0 : trusted ? Math.max(1, Math.round(box!.inlineSize)) : Math.max(1, Math.round(w * ratio));
  const height = h === 0 ? 0 : trusted ? Math.max(1, Math.round(box!.blockSize)) : Math.max(1, Math.round(h * ratio));
  return { cssWidth: w, cssHeight: h, width, height, scaleX: w === 0 ? ratio : width / w, scaleY: h === 0 ? ratio : height / h };
}

export interface CanvasContextHost {
  width: number;
  height: number;
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
}

export interface CanvasLayerOptions<Context> {
  /** The context of the canvas (default `canvas.getContext("2d")`); tests pass a recording one. */
  getContext?: (canvas: CanvasContextHost) => Context | null;
  /** Called after `contextlost` (the layer draws nothing until it is restored) and after `contextrestored`. */
  onContextLost?: () => void;
  onContextRestored?: () => void;
}

export interface CanvasLayer<Context> {
  readonly canvas: CanvasContextHost;
  /** The size last applied, or null before the first. */
  readonly size: BackingSize | null;
  /** Applies a size; true when the backing store changed (it was cleared: the caller redraws). */
  resize(size: BackingSize): boolean;
  /** The context with the layer's scale applied, or null when the context is lost, the layer released or the size zero. */
  context(): Context | null;
  readonly lost: boolean;
  readonly released: boolean;
  /** Gives the backing store back (a hidden document); `resize` or `restore` brings it back. */
  release(): void;
  /** Brings a released layer back at the size it had; true when the backing store was made again. */
  restore(): boolean;
  dispose(): void;
}

type ScalableContext = { setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void };

export function createCanvasLayer<Context extends ScalableContext>(canvas: CanvasContextHost, options: CanvasLayerOptions<Context> = {}): CanvasLayer<Context> {
  let size: BackingSize | null = null;
  let remembered: BackingSize | null = null;
  let lost = false;
  let released = false;
  let cached: Context | null = null;
  const open = options.getContext ?? ((c: CanvasContextHost) => (c as unknown as HTMLCanvasElement).getContext("2d") as unknown as Context | null);

  const onLost = (event: Event): void => {
    event.preventDefault();   // without it the browser never restores the context
    lost = true;
    cached = null;
    options.onContextLost?.();
  };
  const onRestored = (): void => {
    lost = false;
    cached = null;
    options.onContextRestored?.();
  };
  canvas.addEventListener("contextlost", onLost);
  canvas.addEventListener("contextrestored", onRestored);

  return {
    canvas,
    get size() { return size; },
    get lost() { return lost; },
    get released() { return released; },
    resize(next) {
      const changed = !size || size.width !== next.width || size.height !== next.height;
      if (changed) {
        canvas.width = next.width;
        canvas.height = next.height;
      }
      size = next;
      if (next.width > 0 && next.height > 0) remembered = next;
      released = next.width === 0 || next.height === 0;
      return changed;
    },
    restore() {
      if (!released || !remembered) return false;
      return this.resize(remembered);
    },
    context() {
      if (lost || released || !size) return null;
      cached ??= open(canvas);
      cached?.setTransform(size.scaleX, 0, 0, size.scaleY, 0, 0);
      return cached;
    },
    release() {
      canvas.width = 0;
      canvas.height = 0;
      released = true;
      size = null;
      cached = null;
    },
    dispose() {
      canvas.removeEventListener("contextlost", onLost);
      canvas.removeEventListener("contextrestored", onRestored);
    },
  };
}

export interface SizeEnv {
  ResizeObserver?: (new (callback: (entries: ResizeObserverEntry[]) => void) => { observe(target: Element, options?: { box?: string }): void; disconnect(): void }) | null;
  devicePixelRatio?: () => number;
  addResizeListener?: (listener: () => void) => () => void;
}

/**
 * Reports the size of `target` as a `BackingSize`: from the entry's `devicePixelContentBoxSize` when the browser has one,
 * else from its content box and the ratio. It reports again when the ratio changes without a layout change (a move to
 * another display, the page zoom). Returns the function that stops it.
 */
export function observeSize(target: Element, onSize: (size: BackingSize) => void, env: SizeEnv = {}): () => void {
  const Observer = env.ResizeObserver !== undefined ? env.ResizeObserver : typeof ResizeObserver !== "undefined" ? ResizeObserver : null;
  if (!Observer) return () => {};
  const ratio = env.devicePixelRatio ?? (() => (typeof window !== "undefined" ? window.devicePixelRatio : 1) || 1);
  let css = { width: 0, height: 0 };
  let box: DeviceBox | null = null;
  let last = "";
  const report = (): void => {
    const size = backingSizeFor(css.width, css.height, ratio(), box);
    const key = `${size.cssWidth}x${size.cssHeight}@${size.width}x${size.height}`;
    if (key === last) return;
    last = key;
    onSize(size);
  };
  const observer = new Observer((entries) => {
    const entry = entries[entries.length - 1];
    if (!entry) return;
    const content = entry.contentBoxSize?.[0];
    css = content ? { width: content.inlineSize, height: content.blockSize } : { width: entry.contentRect.width, height: entry.contentRect.height };
    const device = (entry as ResizeObserverEntry & { devicePixelContentBoxSize?: readonly DeviceBox[] }).devicePixelContentBoxSize?.[0];
    box = device ? { inlineSize: device.inlineSize, blockSize: device.blockSize } : null;
    report();
  });
  try { observer.observe(target, { box: "device-pixel-content-box" }); } catch { observer.observe(target); }
  const stop = env.addResizeListener
    ? env.addResizeListener(report)
    : typeof window !== "undefined" ? (() => { window.addEventListener("resize", report); return () => window.removeEventListener("resize", report); })() : () => {};
  return () => { observer.disconnect(); stop(); };
}

/** Calls `onChange(visible)` when the document is hidden or shown; the caller suspends the scheduler and releases the layers. */
export function watchVisibility(onChange: (visible: boolean) => void, doc: Pick<Document, "addEventListener" | "removeEventListener" | "hidden"> | null = typeof document !== "undefined" ? document : null): () => void {
  if (!doc) return () => {};
  const listener = (): void => onChange(!doc.hidden);
  doc.addEventListener("visibilitychange", listener);
  return () => doc.removeEventListener("visibilitychange", listener);
}

/**
 * The rule of PRF-02 for a hidden document: it stops drawing and releases its backing stores; when it is shown again the
 * layers come back at their old size and everything is invalidated, so the first visible frame is complete. Returns the
 * function that stops watching.
 */
export function manageVisibility(
  scheduler: Pick<FrameScheduler, "suspend" | "resume">, layers: ReadonlyArray<{ release(): void; restore(): boolean }>,
  doc?: Pick<Document, "addEventListener" | "removeEventListener" | "hidden"> | null,
): () => void {
  return watchVisibility((visible) => {
    if (visible) {
      for (const layer of layers) layer.restore();
      scheduler.resume();
    } else {
      scheduler.suspend();
      for (const layer of layers) layer.release();
    }
  }, doc);
}

// ---------------------------------------------------------------------------------------------------------------------
// Labels during a gesture (FMT-03)

/** A frame slower than this during a gesture stops new labels. */
export const SLOW_FRAME_MS = 12;
/** New labels return this long after the gesture pauses. */
export const GESTURE_QUIET_MS = 100;

export interface GestureGovernorEnv {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface GestureGovernor {
  /** A wheel or drag event arrived. */
  gesture(): void;
  /** The last frame took `ms` of draw calls. */
  frameDone(ms: number): void;
  /** May the next frame draw labels it has not drawn before? */
  allowNewLabels(): boolean;
  dispose(): void;
}

/**
 * `onResume` fires 100 ms after the last gesture event, when new labels are allowed again, so the host can schedule the frame
 * that draws them (`invalidate("rows")`).
 */
export function createGestureGovernor(onResume: () => void, env?: GestureGovernorEnv): GestureGovernor {
  const clock: GestureGovernorEnv = env ?? {
    now: () => performance.now(),
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  let lastGesture = Number.NEGATIVE_INFINITY;
  let lastFrameMs = 0;
  let timer: unknown = null;
  const active = (): boolean => clock.now() - lastGesture < GESTURE_QUIET_MS;
  return {
    gesture() {
      lastGesture = clock.now();
      if (timer !== null) clock.clearTimeout(timer);
      timer = clock.setTimeout(() => { timer = null; if (lastFrameMs > SLOW_FRAME_MS) onResume(); }, GESTURE_QUIET_MS);
    },
    frameDone(ms) { lastFrameMs = ms; },
    allowNewLabels() { return !(active() && lastFrameMs > SLOW_FRAME_MS); },
    dispose() { if (timer !== null) clock.clearTimeout(timer); timer = null; },
  };
}
