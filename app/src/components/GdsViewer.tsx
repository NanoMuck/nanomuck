import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Popover } from "../ui";
import { ViewerList, ViewerTools, useViewerCompact } from "./ViewerDocument";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { ExternalLink, Maximize2, Minus, Plus, RefreshCw } from "lucide-react";
import { api } from "../api/client";
import type { GdsInfo, GdsLayerInfo, GdsWindow } from "../ide/pipeline";
import {
  DEBOUNCE_MS, KEY_ZOOM, SHAPE_BUDGET, UM, applyPreset, coordinateDigits, drawWindow, fitView, formatCount, formatDie,
  formatUm, formatUmPerPixel, filterLayers, hitTest, isMetalLayer, keyAction, layerColor, minSizeUm, needsLayerFilter,
  normalizeBbox, normalizeWindow, paletteOf, panBy, pdkTitle, pictureRects, placeView, requestBbox, resizeView, scaleBar, toggleLayer, truncationNotice,
  windowCovers, zoomAt, zoomLimits, allLayers, skippedNotice,
} from "../ide/gdsView";
import type { Bbox, DrawStats, FetchedWindow, GdsWindowOptions, Hit, Palette, View, ViewAction } from "../ide/gdsView";
import "./gdsViewer.css";

// The in-IDE layout viewer: draws the shapes of a real GDSII file (served window by window by
// nanomuckd, daemon/nanomuckd/gds_view.py) on a canvas. The geometry rules live in
// ide/gdsView.ts; this file is the browser side. Everything that changes at pointer speed (the
// view, the loaded window, the layer set) lives in a plain object outside React state and is
// painted straight to the canvas; React renders only the chrome around it.

/** The two daemon calls the viewer makes; api.gdsInfo / api.gdsWindow by default, a fake in tests. */
export interface GdsClient {
  info(descriptorPath: string, path: string, top?: string): Promise<GdsInfo>;
  window(descriptorPath: string, path: string, window: Bbox, options?: GdsWindowOptions): Promise<GdsWindow>;
}

export interface Props {
  /** The project file: the daemon resolves `path` inside that project. */
  descriptorPath: string;
  /** The GDS file, relative to the project root. */
  path: string;
  /** Heading; defaults to the file name. */
  title?: string;
  /** Shown as a button next to the viewer; opens the same file in native KLayout. */
  onOpenNative?: () => void;
  /** For a file that can change, such as one of the project: a button that reads it again. */
  refresh?: boolean;
  /** Another text says that the same `path` has another content: it is read again, and the view and the hidden layers stay. */
  revision?: string;
  /** The address of the picture that the build made of this whole file. It stands in until the first shapes are there. */
  preview?: string;
  /** The place to show. It is shown once for each `id`; afterwards the view belongs to the user again. */
  focus?: { box: Bbox; id: number };
  /** What the cell outlines are for this caller, such as "Device names": the name of their button. They are then on from the start. */
  outlines?: string;
  client?: GdsClient;
  /** The project's PDK id (for example "sky130A"), only used to name the layer palette's source. */
  pdk?: string;
}
export type GdsViewerProps = Props;

const defaultClient: GdsClient = {
  info: (descriptorPath, path, top) => api.gdsInfo(descriptorPath, path, top),
  window: (descriptorPath, path, window, options) => api.gdsWindow(descriptorPath, path, window, options),
};

const NO_KEYS: ReadonlySet<string> = new Set<string>();
const NO_LAYERS: GdsLayerInfo[] = [];
const FALLBACK_SIZE = { width: 640, height: 400 };
const EMPTY_BBOX: Bbox = [0, 0, 100, 100];
const MOUSE_HINT = "Scroll to zoom, drag to pan, double-click to fit.";
const KEY_HINT = "With the layout focused: + and - zoom, arrow keys pan, 0 or Home fits.";

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const requestFrame = (callback: () => void): number =>
  typeof requestAnimationFrame === "function" ? requestAnimationFrame(callback) : (setTimeout(callback, 16) as unknown as number);
const cancelFrame = (id: number) => (typeof cancelAnimationFrame === "function" ? cancelAnimationFrame(id) : clearTimeout(id));

// --- the engine: everything that changes at pointer speed lives outside React state ---------

interface Live {
  /** False before mount and after unmount: late responses are ignored. */
  alive: boolean;
  infoTicket: number;
  requestTicket: number;
  client: GdsClient;
  descriptorPath: string;
  path: string;
  info: GdsInfo | null;
  palette: Palette;
  /** The window request in flight: aborted as soon as the view it was asked for is no longer the view (UI-09). */
  abort: AbortController | null;
  /** Ask only for the visible layers: a huge file, or a window that overflowed the shape budget. */
  constrained: boolean;
  view: View | null;
  /** The whole-layout view at the current canvas size; bounds how far the user can zoom out. */
  fit: View | null;
  /** True until the user pans or zooms: a resized canvas then re-fits. */
  autoFit: boolean;
  /** The place to show as soon as the file is read. */
  focus: Bbox | null;
  size: { width: number; height: number; dpr: number };
  win: GdsWindow | null;
  picture: HTMLImageElement | null;
  /** The window held: what it covers, the layer filter it was asked with, and whether it carries cell outlines. */
  fetched: (FetchedWindow & { filter: string[] | null; cells: boolean }) | null;
  visible: ReadonlySet<string>;
  cells: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  frame: number | null;
  dirty: boolean;
  pointer: { x: number; y: number } | null;
  drag: { id: number; x: number; y: number } | null;
}

function newLive(): Live {
  return {
    alive: false, infoTicket: 0, requestTicket: 0, client: defaultClient, descriptorPath: "", path: "",
    info: null, palette: {}, abort: null, constrained: false, view: null, fit: null, autoFit: true, focus: null,
    size: { width: 0, height: 0, dpr: 1 }, win: null, picture: null, fetched: null, visible: NO_KEYS, cells: false,
    timer: null, frame: null, dirty: false, pointer: null, drag: null,
  };
}

interface Ui {
  canvas(): HTMLCanvasElement | null;
  stage(): HTMLElement | null;
  setInfo(value: GdsInfo | null): void;
  setLoading(value: boolean): void;
  setInfoError(value: string | null): void;
  setWindowError(value: string | null): void;
  setFetching(value: boolean): void;
  setWin(value: GdsWindow | null): void;
  setVisible(value: ReadonlySet<string>): void;
  setNoCanvas(value: boolean): void;
  setDrawn(value: DrawStats | null): void;
  setScale(value: number): void;
  setPointer(value: Hit | null): void;
}

function createController(live: Live, ui: Ui) {
  function localPoint(event: { clientX: number; clientY: number }) {
    const rect = ui.canvas()?.getBoundingClientRect();
    return { x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) };
  }

  /** Match the canvas bitmap to its on-screen size (and the display's pixel ratio). True when the size changed. */
  function measure(): boolean {
    const canvas = ui.canvas();
    const stage = ui.stage();
    if (!canvas || !stage) return false;
    const rect = stage.getBoundingClientRect();
    // A hidden panel measures 0: keep the last size (or a plausible one) until it is shown.
    const width = rect.width > 0 ? Math.round(rect.width) : live.size.width || FALLBACK_SIZE.width;
    const height = rect.height > 0 ? Math.round(rect.height) : live.size.height || FALLBACK_SIZE.height;
    const dpr = clamp(typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1, 1, 3);
    const changed = width !== live.size.width || height !== live.size.height || dpr !== live.size.dpr;
    if (changed) {
      live.size = { width, height, dpr };
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
    }
    return changed;
  }

  function draw(): void {
    const canvas = ui.canvas();
    const view = live.view;
    if (!canvas || !view) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) { ui.setNoCanvas(true); return; }
    ctx.setTransform(live.size.dpr, 0, 0, live.size.dpr, 0, 0);
    ui.setDrawn(drawWindow(ctx, live.win, view, live.palette, live.visible, {
      cellOutlines: live.cells, ...(live.cells ? { outlineColor: getComputedStyle(canvas).color || "currentColor" } : {}) }));
    const box = !live.win && live.picture && normalizeBbox(live.info?.bboxUm);
    if (box) ctx.drawImage(live.picture!, ...(pictureRects(live.picture!, box, view) as [number, number, number, number, number, number, number, number]));
    ui.setScale(view.scale);
  }

  function setPicture(picture: HTMLImageElement | null): void {
    live.picture = picture;
    if (!live.win) scheduleFrame(true);
  }

  function updatePointer(): void {
    const view = live.view;
    const point = live.pointer;
    if (!view || !point) { ui.setPointer(null); return; }
    // Scanning the window for what is under the pointer is skipped while dragging.
    ui.setPointer(live.drag ? { ...hitTest(view, null, point.x, point.y), layers: [] } : hitTest(view, live.win, point.x, point.y, live.visible, 3));
  }

  function runFrame(): void {
    if (!live.alive) return;
    if (live.dirty) { live.dirty = false; draw(); }
    updatePointer();
  }

  /** Repaint at most once per animation frame; pointer-only changes skip the repaint. */
  function scheduleFrame(redraw: boolean): void {
    if (redraw) live.dirty = true;
    if (live.frame !== null) return;
    let ran = false;
    const id = requestFrame(() => { ran = true; live.frame = null; runFrame(); });
    if (!ran) live.frame = id;
  }

  function clearTimer(): void {
    if (live.timer !== null) { clearTimeout(live.timer); live.timer = null; }
  }

  /**
   * Abort the window request in flight. Its answer would be about a view nobody is looking at, and a large
   * layout makes the daemon work for seconds per window: stale requests used to queue behind each other, so a
   * few quick zoom or pan gestures left "Updating…" on screen until every stale window had been computed (UI-09).
   */
  function abortPending(): void {
    const pending = live.abort;
    live.abort = null;
    pending?.abort();
  }

  function startRequest(view: View, filter: string[] | null): void {
    abortPending();
    const ticket = ++live.requestTicket;
    const controller = new AbortController();
    live.abort = controller;
    ui.setFetching(true);
    ui.setWindowError(null);
    const cells = live.cells;
    const options: GdsWindowOptions = { minSize: minSizeUm(view.scale), maxShapes: SHAPE_BUDGET, signal: controller.signal };
    if (filter) options.layers = filter;
    if (cells) options.cells = true; // the daemon scans no cell instance unless the outlines are on
    let pending: Promise<GdsWindow>;
    try { pending = live.client.window(live.descriptorPath, live.path, requestBbox(view), options); }
    catch (error) { pending = Promise.reject(error); }
    pending.then((raw) => {
      // An answer to an older request (a client that ignores the abort) is simply dropped.
      if (!live.alive || ticket !== live.requestTicket) return;
      if (live.abort === controller) live.abort = null;
      const result = normalizeWindow(raw);
      const partial = result.truncated || Boolean(result.drawnSizeUm); // shapes of this view are missing: whole layers, or the small ones
      live.fetched = { windowUm: result.windowUm, minSizeUm: result.minSizeUm, truncated: partial, filter, cells };
      if (partial) live.constrained = true; // from now on only visible layers compete for the budget
      live.win = result;
      ui.setWin(result);
      ui.setFetching(false);
      draw();
      updatePointer();
    }, (error: unknown) => {
      if (!live.alive || ticket !== live.requestTicket) return; // includes the abort of a request that was replaced
      if (live.abort === controller) live.abort = null;
      ui.setFetching(false);
      ui.setWindowError(messageOf(error));
    });
  }

  /** Ask for a new window only when the one already held no longer describes the view. */
  function maybeFetch(force = false): void {
    const info = live.info;
    const view = live.view;
    if (!info || !view || info.layers.length === 0) return;
    const filter = live.constrained ? [...live.visible].sort() : null;
    if (filter && filter.length === 0 && !live.cells) { abortPending(); live.requestTicket++; ui.setFetching(false); return; }
    const fetched = live.fetched;
    const layersCovered = !filter || !fetched || fetched.filter === null || filter.every((key) => fetched.filter!.includes(key));
    const cellsCovered = !live.cells || fetched?.cells === true; // outlines are on: the window must have been asked for them
    if (!force && windowCovers(fetched, view) && layersCovered && cellsCovered) {
      abortPending(); // a request still on its way is not needed: the window held already covers this view
      live.requestTicket++; // an older request must not replace a window that already covers this view
      ui.setFetching(false);
      ui.setWindowError(null); // what is drawn is complete for this view, so an earlier failure no longer matters
      return;
    }
    startRequest(view, filter);
  }

  function scheduleFetch(delay: number = DEBOUNCE_MS): void {
    clearTimer();
    live.timer = setTimeout(() => { live.timer = null; if (live.alive) maybeFetch(); }, delay);
  }

  function fitBox(): Bbox { return normalizeBbox(live.info?.bboxUm) ?? EMPTY_BBOX; }

  function fit(): void {
    if (!live.info) return;
    const view = fitView(fitBox(), live.size.width, live.size.height);
    live.fit = view;
    live.view = view;
    live.autoFit = true;
    scheduleFrame(true);
    scheduleFetch();
  }

  function navigate(view: View): void {
    if (!live.view || view === live.view) return;
    live.view = view;
    live.autoFit = false;
    scheduleFrame(true);
    scheduleFetch();
  }

  function focus(place: Bbox): void {
    if (!live.info) { live.focus = place; return; }
    const view = placeView(place, fitBox(), live.size.width, live.size.height);
    if (view) navigate(view);
  }

  function perform(action: ViewAction): void {
    const view = live.view;
    if (!view) return;
    if (action.kind === "fit") { fit(); return; }
    const limits = live.fit ? zoomLimits(live.fit) : undefined;
    navigate(action.kind === "zoom" ? zoomAt(view, view.width / 2, view.height / 2, action.factor, limits) : panBy(view, action.dx, action.dy));
  }

  function setVisible(next: ReadonlySet<string>): void {
    live.visible = next;
    ui.setVisible(next);
    draw(); // a toggle repaints at once from the shapes already loaded
    updatePointer();
    if (live.constrained || live.win?.truncated) scheduleFetch();
  }

  function setCells(on: boolean): void {
    live.cells = on;
    draw();
    if (on) maybeFetch(); // the window held may have been asked for without outlines (UI-10)
  }

  function retryWindow(): void {
    live.fetched = null;
    maybeFetch(true);
  }

  /**
   * Read the file in live.descriptorPath/live.path; the returned function cancels. `again`: it is the file that is shown, with
   * another content perhaps. Then the picture stays until the new shapes are there, and the view and the hidden layers stay for good.
   */
  function load(again = false): () => void {
    const ticket = ++live.infoTicket;
    live.requestTicket++;
    abortPending();
    clearTimer();
    ui.setInfoError(null); ui.setWindowError(null); ui.setFetching(again);
    if (!again) {
      Object.assign(live, { info: null, win: null, fetched: null, view: null, fit: null, autoFit: true, constrained: false, visible: NO_KEYS, palette: {}, pointer: null, drag: null });
      ui.setInfo(null); ui.setWin(null); ui.setVisible(NO_KEYS); ui.setDrawn(null); ui.setPointer(null); ui.setLoading(true);
    }
    let pending: Promise<GdsInfo>;
    try { pending = live.client.info(live.descriptorPath, live.path); }
    catch (error) { pending = Promise.reject(error); }
    pending.then((info) => {
      if (!live.alive || ticket !== live.infoTicket) return;
      const next = allLayers(info.layers);
      for (const { key } of live.info?.layers ?? NO_LAYERS) if (!live.visible.has(key)) next.delete(key);
      live.info = info;
      live.palette = paletteOf(info.layers);
      live.constrained = needsLayerFilter(info);
      live.visible = next;
      ui.setInfo(info);
      ui.setVisible(next);
      ui.setLoading(false);
      measure();
      live.fit = fitView(fitBox(), live.size.width, live.size.height);
      if (live.autoFit) live.view = live.fit;
      const place = live.focus && placeView(live.focus, fitBox(), live.size.width, live.size.height);
      live.focus = null;
      if (place) { live.view = place; live.autoFit = false; }
      live.fetched = null;
      live.requestTicket++; // a request made while the file was read again asked for the old view
      abortPending();
      clearTimer();
      maybeFetch(true);
      if (!live.abort) { live.win = null; ui.setWin(null); ui.setFetching(false); } // nothing to ask for: what was drawn is of the old content
      draw();
    }, (error: unknown) => {
      if (!live.alive || ticket !== live.infoTicket) return;
      ui.setInfoError(messageOf(error));
      ui.setLoading(false); ui.setFetching(false);
    });
    return () => { if (ticket === live.infoTicket) { live.infoTicket++; live.requestTicket++; abortPending(); clearTimer(); } };
  }

  function resize(): void {
    if (!measure()) return;
    const view = live.view;
    if (!view || !live.info) return;
    const whole = fitView(fitBox(), live.size.width, live.size.height);
    live.fit = whole;
    live.view = live.autoFit ? whole : resizeView(view, live.size.width, live.size.height);
    draw(); // resizing the bitmap cleared it
    scheduleFetch();
  }

  function dispose(): void {
    live.alive = false;
    abortPending();
    clearTimer();
    if (live.frame !== null) { cancelFrame(live.frame); live.frame = null; }
  }

  function wheel(event: WheelEvent): void {
    const view = live.view;
    if (!view) return;
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
    const factor = clamp(Math.exp(-event.deltaY * unit * 0.0015), 0.5, 2);
    const point = localPoint(event);
    navigate(zoomAt(view, point.x, point.y, factor, live.fit ? zoomLimits(live.fit) : undefined));
  }

  function keyDown(event: ReactKeyboardEvent<HTMLCanvasElement>): void {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const action = keyAction(event.key);
    if (!action) return;
    event.preventDefault();
    perform(action);
  }

  function pointerDown(event: ReactPointerEvent<HTMLCanvasElement>): void {
    if (event.button !== 0 && event.button !== 1) return;
    live.drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* not a real pointer: nothing to capture */ }
    event.currentTarget.dataset.dragging = "true";
    event.currentTarget.focus({ preventScroll: true });
  }

  function pointerMove(event: ReactPointerEvent<HTMLCanvasElement>): void {
    live.pointer = localPoint(event);
    const drag = live.drag;
    if (drag && drag.id === event.pointerId && live.view) {
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      drag.x = event.clientX;
      drag.y = event.clientY;
      if (dx || dy) navigate(panBy(live.view, dx, dy));
    }
    scheduleFrame(false);
  }

  function pointerEnd(event: ReactPointerEvent<HTMLCanvasElement>): void {
    if (live.drag && live.drag.id === event.pointerId) {
      live.drag = null;
      delete event.currentTarget.dataset.dragging;
      try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* already released */ }
    }
    scheduleFrame(false);
  }

  function pointerLeave(): void {
    live.pointer = null;
    scheduleFrame(false);
  }

  return { measure, setPicture, load, resize, dispose, focus, perform, setVisible, setCells, retryWindow, wheel, keyDown, pointerDown, pointerMove, pointerEnd, pointerLeave };
}

// --- the component ---------------------------------------------------------------------------

const LayerRow = memo(function LayerRow({ layer, color, checked, onToggle }: {
  layer: GdsLayerInfo; color: string; checked: boolean; onToggle: (key: string, on: boolean) => void;
}) {
  return (
    <li className="gds-layer">
      <label>
        <input type="checkbox" checked={checked} aria-label={`${layer.name} (${layer.key})`}
          onChange={(event) => onToggle(layer.key, event.currentTarget.checked)} />
        <span className="gds-swatch" style={{ backgroundColor: color }} aria-hidden="true" />
        <span className="gds-layer-name">{layer.name}</span>
        <span className="gds-layer-key">{layer.key}</span>
        <span className="gds-layer-count" title={layer.shapes === null ? "Shape count unknown: the file is too large to count" : `${formatCount(layer.shapes)} shapes`}>{formatCount(layer.shapes)}</span>
      </label>
    </li>
  );
});

function samePointer(a: Hit | null, b: Hit | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return Math.abs(a.x - b.x) < 1e-4 && Math.abs(a.y - b.y) < 1e-4 && a.layers.length === b.layers.length
    && a.layers.every((key, index) => key === b.layers[index]);
}

function sameStats(a: DrawStats | null, b: DrawStats | null): boolean {
  if (a === b) return true;
  return !!a && !!b && a.shapes === b.shapes && a.layers === b.layers && a.instances === b.instances && a.skippedSmall === b.skippedSmall && a.skippedMore === b.skippedMore && a.skippedLayers === b.skippedLayers;
}

export function GdsViewer({ descriptorPath, path, title, onOpenNative, refresh, revision, preview, focus, outlines, client, pdk }: Props) {
  const hintId = useId();
  const compact = useViewerCompact();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [info, setInfo] = useState<GdsInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [windowError, setWindowError] = useState<string | null>(null);
  const [fetching, setFetching] = useState(false);
  const [win, setWin] = useState<GdsWindow | null>(null);
  const [visible, setVisible] = useState<ReadonlySet<string>>(NO_KEYS);
  const [query, setQuery] = useState("");
  const [cells, setCells] = useState(outlines !== undefined);
  const [attempt, setAttempt] = useState(0);
  const [noCanvas, setNoCanvas] = useState(false);
  const [picture, setPicture] = useState(false);
  const [drawn, setDrawn] = useState<DrawStats | null>(null);
  const [scale, setScale] = useState(0);
  const [pointer, setPointer] = useState<Hit | null>(null);

  const liveRef = useRef<Live | null>(null);
  if (liveRef.current === null) liveRef.current = { ...newLive(), cells };
  const live = liveRef.current;
  const controller = useMemo(() => createController(live, {
    canvas: () => canvasRef.current,
    stage: () => stageRef.current,
    setInfo, setLoading, setInfoError, setWindowError, setFetching, setWin, setVisible, setNoCanvas, setScale,
    setDrawn: (next) => setDrawn((previous) => (sameStats(previous, next) ? previous : next)),
    setPointer: (next) => setPointer((previous) => (samePointer(previous, next) ? previous : next)),
  }), [live]);

  useEffect(() => { live.client = client ?? defaultClient; });
  // Mount: size the canvas, take wheel events (a passive React handler could not stop the page scrolling), follow resizes.
  useEffect(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    live.alive = true;
    controller.measure();
    canvas?.addEventListener("wheel", controller.wheel, { passive: false });
    const observer = typeof ResizeObserver === "undefined" || !stage ? null : new ResizeObserver(() => controller.resize());
    if (stage) observer?.observe(stage);
    return () => {
      canvas?.removeEventListener("wheel", controller.wheel);
      observer?.disconnect();
      controller.dispose();
    };
  }, [controller, live]);
  useEffect(() => {
    const same = live.descriptorPath === descriptorPath && live.path === path;
    if (!same) live.focus = null; // a place in the file before
    live.descriptorPath = descriptorPath;
    live.path = path;
    return controller.load(same && live.info !== null);
  }, [controller, live, descriptorPath, path, attempt, revision]);
  useEffect(() => {
    if (!preview) return;
    const image = new Image();
    image.onload = () => { controller.setPicture(image); setPicture(true); };
    image.src = preview;
    return () => { image.onload = null; controller.setPicture(null); setPicture(false); };
  }, [controller, preview]);
  const focusId = focus?.id;
  useEffect(() => { if (focus) controller.focus(focus.box); }, [controller, focusId]); // after the file: a place that comes with a new file is one of it

  const fileName = title ?? path.split(/[\\/]/).at(-1) ?? path;
  const layers = info?.layers ?? NO_LAYERS;
  const palette = useMemo(() => paletteOf(layers), [layers]);
  const names = useMemo(() => new Map(layers.map((layer) => [layer.key, layer.name])), [layers]);
  const shown = useMemo(() => filterLayers(layers, query), [layers, query]);
  const hasMetals = useMemo(() => layers.some(isMetalLayer), [layers]);
  const onToggle = useCallback((key: string, on: boolean) => controller.setVisible(toggleLayer(live.visible, key, on)), [controller, live]);
  const rows = useMemo(() => shown.map((layer) => (
    <LayerRow key={layer.key} layer={layer} color={layerColor(palette, layer.key, layer.layer, layer.datatype)} checked={visible.has(layer.key)} onToggle={onToggle} />
  )), [shown, visible, palette, onToggle]);

  const retry = () => { if (infoError) setAttempt((count) => count + 1); else controller.retryWindow(); };
  const choosePreset = (preset: "all" | "none" | "metals") => controller.setVisible(applyPreset(preset, layers));
  const toggleCells = () => { const next = !cells; setCells(next); controller.setCells(next); };

  const usable = info ? normalizeBbox(info.bboxUm) : null;
  const die = info ? (usable ? formatDie(info.bboxUm) : "empty") : "";
  const digits = coordinateDigits(scale, info?.dbuUm);
  const under = pointer && pointer.layers.length
    ? ` · ${pointer.layers.slice(0, 3).map((key) => names.get(key) ?? key).join(", ")}${pointer.layers.length > 3 ? ` +${pointer.layers.length - 3} more` : ""}` : "";
  const pointerText = pointer
    ? `Pointer x ${formatUm(pointer.x, digits)} ${UM}, y ${formatUm(pointer.y, digits)} ${UM}${under}`
    : "Pointer: move over the layout";
  const canvasLabel = info
    ? `Layout drawing of ${info.file}: top cell ${info.top}, die ${die}; ${formatCount(drawn?.shapes ?? 0)} shapes drawn on ${drawn?.layers ?? 0} layers.`
    : `Layout drawing of ${fileName}: ${infoError ? "could not be loaded" : "loading"}.`;
  const pdkName = pdkTitle(pdk);
  const bar = info && layers.length && !infoError ? scaleBar(scale) : null;

  return (
    <section className="gds-viewer" aria-label={`Layout viewer: ${fileName}`} aria-busy={loading || fetching}>
      <ViewerTools>
        <button type="button" aria-label="Zoom in" title="Zoom in (+)" disabled={!info} onClick={() => controller.perform({ kind: "zoom", factor: KEY_ZOOM })}><Plus size={13} aria-hidden="true" /></button>
        <button type="button" aria-label="Zoom out" title="Zoom out (-)" disabled={!info} onClick={() => controller.perform({ kind: "zoom", factor: 1 / KEY_ZOOM })}><Minus size={13} aria-hidden="true" /></button>
        <button type="button" aria-label="Fit layout to the window" title="Fit (0 or Home)" disabled={!info} onClick={() => controller.perform({ kind: "fit" })}><Maximize2 size={13} aria-hidden="true" />{compact ? null : " Fit"}</button>
        {refresh && <button type="button" aria-label="Refresh" title="Refresh: read the file again" disabled={loading} onClick={() => setAttempt((count) => count + 1)}><RefreshCw size={13} aria-hidden="true" /></button>}
        {onOpenNative && <button type="button" className="gds-native" aria-label="Open KLayout" title="Open in native klayout inside the IDE" onClick={onOpenNative}><ExternalLink size={13} aria-hidden="true" />{compact ? null : " Open KLayout"}</button>}
      </ViewerTools>
      <div className="gds-body">
        <div className="gds-stage" ref={stageRef}>
          <canvas ref={canvasRef} data-own-zoom="" className="gds-canvas" role="img" tabIndex={0} aria-label={canvasLabel} aria-describedby={hintId}
            onKeyDown={controller.keyDown} onPointerDown={controller.pointerDown} onPointerMove={controller.pointerMove}
            onPointerUp={controller.pointerEnd} onPointerCancel={controller.pointerEnd} onPointerLeave={controller.pointerLeave}
            onDoubleClick={() => controller.perform({ kind: "fit" })} />
          {bar && <div className="gds-scale" aria-hidden="true" style={{ width: bar.px }}>{bar.text}</div>}
          {loading && <div className="gds-overlay" aria-hidden="true">Loading layout…</div>}
          {!loading && !infoError && !win && fetching && <div className={picture ? "gds-overlay gds-overlay-low" : "gds-overlay"} aria-hidden="true">{picture ? "Picture from the build. Loading the shapes…" : "Loading shapes…"}</div>}
          {noCanvas && <div className="gds-overlay">This environment cannot draw the layout canvas, so the preview is unavailable.{onOpenNative ? " Use the native klayout button instead." : ""}</div>}
          {infoError && (
            <div className="gds-alert" role="alert">
              <strong>The layout could not be opened.</strong>
              <span>{infoError}</span>
              {onOpenNative && <span>The file may still open in native klayout.</span>}
              <button type="button" onClick={retry}>Retry</button>
            </div>
          )}
          {!infoError && windowError && (
            <div className="gds-alert" role="alert">
              <strong>The shapes for this view could not be loaded.</strong>
              <span>{windowError}</span>
              <button type="button" onClick={retry}>Retry</button>
            </div>
          )}
        </div>
        {/* The list's column exists from the first render, so the drawing keeps its size when the layers arrive. Beside the drawing it collapses to a rail; under 480 px it is a popover from the strip. */}
        {info ? (
          <ViewerList label="Layers" count={`${layers.filter((layer) => visible.has(layer.key)).length} of ${layers.length} shown`}>
            <div className="gds-presets" role="group" aria-label="Layer presets">
              <button type="button" onClick={() => choosePreset("all")}>All</button>
              <button type="button" onClick={() => choosePreset("none")}>None</button>
              <button type="button" disabled={!hasMetals} title={hasMetals ? "Metals only: show only the metal layers" : "Metals only: no layer name looks like a metal layer"} onClick={() => choosePreset("metals")}>Metals only</button>
              <button type="button" aria-pressed={cells} title={outlines ? `${outlines}: show or hide` : "Cell outlines: outline the cell instances in view (the daemon is asked for them only while this is on)"} onClick={toggleCells}>{outlines ?? "Cell outlines"}</button>
            </div>
            <input className="gds-filter" type="search" aria-label="Filter layers" placeholder="Filter layers (name or 68/20)" value={query} onChange={(event) => setQuery(event.target.value)} />
            {shown.length ? <ul className="gds-layer-list" aria-label="Layer list">{rows}</ul> : <p className="gds-empty">{layers.length ? "No layer matches the filter." : "This file has no layers."}</p>}
            <p className="gds-provenance">
              {info.paletteNote ?? (info.palette === "pdk"
                ? `Layer names and colours: ${pdkName ? `${pdkName} ` : "the PDK's "}KLayout layer properties`
                : "Generated colours: the PDK layer file was not found")}
            </p>
          </ViewerList>
        ) : loading ? <aside className="viewer-list" aria-label="Layers" data-open="true"><p className="gds-empty">Loading layers…</p></aside> : null}
      </div>
      {/* One short line on screen; the keys are behind the (i), and the canvas is described by both. */}
      <div className="gds-hint"><span>{MOUSE_HINT}</span><Popover label="Layout keys">{KEY_HINT}</Popover><span id={hintId} hidden>{`${MOUSE_HINT} ${KEY_HINT}`}</span></div>
      {!infoError && (
        <div className="gds-status" role="status" aria-atomic="false">
          {!info ? <span>Loading layout from {fileName}…</span> : (
            <>
              <span>File {info.file}</span>
              <span>Top cell {info.top}</span>
              <span>Die {die}</span>
              <span aria-live="off">{formatCount(drawn?.shapes ?? 0)} shapes drawn</span>
              <span aria-live="off">{formatUmPerPixel(scale)} {UM} per pixel</span>
              {/* The width is reserved: "Updating…" coming and going must not rewrap this row. */}
              <span className="gds-updating" aria-live="off">{fetching ? "Updating…" : ""}</span>
              {!layers.length && <span>The top cell has no shapes.</span>}
              {!!drawn?.skippedSmall && !win?.drawnSizeUm && <span aria-live="off">{skippedNotice(drawn)}</span>}
              {win && (win.truncated || win.drawnSizeUm) && <strong className="gds-warn">{truncationNotice(win)}</strong>}
              {cells && win?.instancesTruncated && <strong className="gds-warn">{outlines ? `${outlines} are incomplete: this view holds more than the ${formatCount(win.instances.length)} shown. Zoom in to see the rest.`
                : `Cell outlines are incomplete: this view holds more cells than the ${formatCount(win.instances.length)} outlined. Zoom in to outline the rest.`}</strong>}
              {/* Its own row, always one line: the text changes with every pointer move and must never change the height of the bar (that resized, and rescaled, the drawing under the pointer). */}
              <span className="gds-pointer" aria-live="off" title={pointerText}>{pointerText}</span>
            </>
          )}
        </div>
      )}
    </section>
  );
}
