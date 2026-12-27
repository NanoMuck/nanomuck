/**
 * The wave pane (MRK-01, MRK-04, ACC-03): two stacked canvases (waves and ruler; cursors, markers and hover), the pointer and
 * wheel handlers, the hover tooltip and the one focusable control, the time cursor as a slider. It composes the W3a modules
 * the way docs/evidence/wave-w3a-2026-11-25.md describes: one frame callback reads the palette, builds the visible rows with
 * the row cache, draws rows and ruler into the wave canvas and the overlay into the overlay canvas. Canvas colours come only
 * from the palette (theme tokens read at draw time); the canvas is `role="img"`, not focusable; a hidden document stops
 * drawing and gives its backing stores back.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DigitalModel } from "../model/types";
import { formatTime, timeDigits } from "../model/time";
import { changeAt } from "../query/digital";
import { formatValue } from "../query/radix";
import { LabelCache, drawDigitalRows } from "../render/digital";
import type { CanvasLike, DigitalRowDraw, StatsPublisher } from "../render/contract";
import {
  createCanvasLayer, createGestureGovernor, manageVisibility, observeSize, scheduleFrame, type CanvasContextHost, type CanvasLayer, type FrameEnv, type FrameScheduler,
} from "../render/frame";
import { drawOverlay } from "../render/overlay";
import { isForcedColors, observeTheme, readFont, readPalette } from "../render/palette";
import { buildRuler, drawRuler } from "../render/ruler";
import { viewsGeometry, type RowView } from "../state/selectors";
import { useWaveSelector, type WaveStore } from "../state/store";
import { hitTest } from "../view/hit";
import { RULER_HEIGHT, layoutRows, maxScroll } from "../view/layout";
import { moveMarker, nearestTick, overlayInput, type Marker } from "../view/markers";
import { digitalActions } from "../state/slices/digital";
import { RowCache, newBuildStats } from "../view/rows";
import { CLICK_SLOP_PX, wheelDeltaPx, wheelPanPixels, wheelSpanFactor, xToTime } from "../view/viewport";
import { CursorSlider } from "./CursorSlider";
import { S, fill } from "./strings";

type Ctx = CanvasLike & { setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void };

export const HOVER_DELAY_MS = 150;

export interface WaveCanvasProps {
  model: DigitalModel;
  views: readonly RowView[];
  store: WaveStore;
  publisher: StatsPublisher | null;
  hidden: boolean;
  /** INT-02: the failure flag of a focus request. */
  flag?: Marker | null;
  /** Tests drive frames by hand. */
  frameEnv?: FrameEnv;
  /** `Simulation waveform, 2 signals over 10 ns`. */
  name: string;
  /** `120 ns`, or `No cursor`. */
  sliderText: string;
  /** Esc: `order` 0 a drag, 1 a popover; the document adds the second cursor and the selection. */
  registerCancel(order: number, cancel: () => boolean): () => void;
}

interface Tip { x: number; y: number; lines: string[] }
/** `marker`: the index of the marker flag that was grabbed (MRK-03: dragging moves it). */
interface Drag { x0: number; y0: number; lastX: number; moved: boolean; region: boolean; marker?: number }

export function WaveCanvas(props: WaveCanvasProps) {
  const { model, views, store } = props;
  const view = useWaveSelector(store, (s) => s.view);
  const cursors = useWaveSelector(store, (s) => s.cursors);
  const markers = useWaveSelector(store, (s) => s.markers);
  const scrollTop = useWaveSelector(store, (s) => s.scrollTop);
  const selection = useWaveSelector(store, (s) => s.selection);
  const pane = useWaveSelector(store, (s) => s.pane);
  const pointerMode = useWaveSelector(store, (s) => s.pointerMode);

  const wrap = useRef<HTMLDivElement>(null);
  const waveCanvas = useRef<HTMLCanvasElement>(null);
  const overlayCanvas = useRef<HTMLCanvasElement>(null);
  const scheduler = useRef<FrameScheduler | null>(null);
  const layers = useRef<{ wave: CanvasLayer<Ctx>; over: CanvasLayer<Ctx> } | null>(null);
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  const drag = useRef<Drag | null>(null);
  const tipTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tipRef = useRef<Tip | null>(null);
  tipRef.current = tip;

  // What the frame callback reads: always the latest props and state, so the scheduler is made once.
  const latest = useRef({ model, views, view, cursors, markers, scrollTop, selection, pane, hover, box, pointerMode, hidden: props.hidden, publisher: props.publisher, flag: props.flag ?? null });
  useLayoutEffect(() => {
    latest.current = { model, views, view, cursors, markers, scrollTop, selection, pane, hover, box, pointerMode, hidden: props.hidden, publisher: props.publisher, flag: props.flag ?? null };
  });

  const rowCache = useRef(new RowCache());
  const labels = useRef(new LabelCache());
  useEffect(() => { rowCache.current.clear(); }, [model]);

  // The canvases, the scheduler, the size and theme observers: made once per mount.
  useEffect(() => {
    const waveEl = waveCanvas.current, overEl = overlayCanvas.current, root = wrap.current;
    if (!waveEl || !overEl || !root) return undefined;
    const open = (canvas: CanvasContextHost): Ctx | null => ((canvas as unknown as HTMLCanvasElement).getContext("2d") as unknown as Ctx | null);
    const wave = createCanvasLayer<Ctx>(waveEl as unknown as CanvasContextHost, { getContext: open, onContextLost: () => sched.invalidate("size"), onContextRestored: () => sched.invalidate("size", "rows") });
    const over = createCanvasLayer<Ctx>(overEl as unknown as CanvasContextHost, { getContext: open, onContextRestored: () => sched.invalidate("cursor") });
    layers.current = { wave, over };
    const governor = createGestureGovernor(() => sched.invalidate("rows"));

    const sched = scheduleFrame((_kinds, info) => {
      const s = latest.current;
      const ctx = wave.context(), octx = over.context(), size = wave.size;
      if (!ctx || !octx || !size) return;
      const t0 = performance.now();
      const style = getComputedStyle(root);
      const palette = readPalette(style), font = readFont(style), forcedColors = isForcedColors();
      const g = viewsGeometry({ width: size.cssWidth, height: size.cssHeight }, s.scrollTop, s.views);
      const stats = newBuildStats();
      const selected = new Set(s.selection);
      const rows: DigitalRowDraw[] = [];
      for (const rowBox of layoutRows(g)) {
        const v = s.views[rowBox.index];
        if (!v || v.kind !== "signal" || v.missing) continue;
        rows.push(rowCache.current.get(s.model, {
          store: v.store, width: v.width, selected: selected.has(v.key), color: v.color, alt: rowBox.index % 2 === 1, box: rowBox,
          ...(v.radix !== undefined ? { radix: v.radix } : {}), names: v.names, ...(v.curve ? { curve: v.curve } : {}),
        }, s.view, size.cssWidth, stats));
      }
      const mono = `${font.size}px ${font.mono}`;
      const ruler = buildRuler({ range: s.view, widthPx: size.cssWidth, timescale: s.model.timescale, measure: (text) => labels.current.measure(ctx, mono, text) });
      const base = { width: size.cssWidth, height: size.cssHeight, dpr: size.scaleX, palette, font, forcedColors };
      const drawn = drawDigitalRows(ctx, { ...base, layer: "digital", rows, grid: ruler.grid }, { labels: labels.current, newLabels: governor.allowNewLabels() });
      drawRuler(ctx, { ...base, height: RULER_HEIGHT, layer: "ruler", ticks: ruler.ticks, unit: ruler.unit });
      drawOverlay(octx, overlayInput({
        base: { ...base }, view: s.view, timescale: s.model.timescale, cursors: s.cursors, markers: s.markers, flag: s.flag,
        ...(s.hover ? { hover: s.hover } : {}), ...(s.box ? { selection: s.box } : {}),
      }));
      const ms = performance.now() - t0;
      governor.frameDone(ms);
      const p = s.publisher;
      if (p) {
        p.set("frames", info.frame); p.set("lastDrawMs", Math.round(ms * 100) / 100); p.set("rowsDrawn", drawn.rowsDrawn);
        p.set("columnsQueried", stats.columns); p.set("probes", stats.probes); p.set("labels", drawn.labels);
        p.set("changes", s.model.stats.changes); p.set("modelBytes", s.model.stats.modelBytes); p.set("loadMs", s.model.stats.loadMs);
      }
    }, props.frameEnv);
    scheduler.current = sched;

    const stopSize = observeSize(root, (size) => {
      store.dispatch({ type: "pane/size", width: size.cssWidth, height: size.cssHeight });
      if (latest.current.hidden) return;
      wave.resize(size); over.resize(size);
      sched.invalidate("size");
    });
    const stopTheme = observeTheme(() => sched.invalidate("theme"));
    const stopVisibility = manageVisibility(sched, [wave, over]);

    // The wheel needs preventDefault, which React's passive listener cannot do.
    const onWheel = (event: WheelEvent) => {
      const s = latest.current;
      const rect = root.getBoundingClientRect();
      const x = event.clientX - rect.left;
      governor.gesture();
      const zoom = () => { event.preventDefault(); store.dispatch({ type: "view/zoom", factor: wheelSpanFactor(event), anchorPx: x }); };
      if (event.ctrlKey) { zoom(); return; }
      if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) { event.preventDefault(); store.dispatch({ type: "view/pan", px: wheelPanPixels(event) }); return; }
      const overflows = maxScroll(viewsGeometry(s.pane, s.scrollTop, s.views)) > 0;
      if (overflows) { event.preventDefault(); store.dispatch({ type: "scroll", top: s.scrollTop + wheelDeltaPx(event) }); } else zoom();
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      root.removeEventListener("wheel", onWheel);
      stopSize(); stopTheme(); stopVisibility();
      sched.dispose(); wave.dispose(); over.dispose();
      scheduler.current = null; layers.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- made once; everything it reads goes through `latest`
  }, [store, props.frameEnv]);

  // Every input that changes what is drawn asks for a frame (cursor-only changes could use the overlay alone; one frame is cheap).
  useEffect(() => { scheduler.current?.invalidate("rows", "time", "cursor"); }, [model, views, view, cursors, markers, scrollTop, selection, hover, box, pane, props.flag]);

  // A hidden document stops drawing and gives its backing stores back; shown again, it comes back at its old size.
  useEffect(() => {
    const sched = scheduler.current, l = layers.current;
    if (!sched || !l) return;
    if (props.hidden) { sched.suspend(); l.wave.release(); l.over.release(); } else { l.wave.restore(); l.over.restore(); sched.resume(); }
  }, [props.hidden]);

  // Esc: a drag (the document adds the second cursor and the selection). The note under a resting pointer goes too, but it came by itself
  // and does not use up the key.
  const { registerCancel } = props;
  useEffect(() => registerCancel(0, () => {
    if (!drag.current) return false;
    drag.current = null; setBox(null);
    return true;
  }), [registerCancel]);
  useEffect(() => registerCancel(1, () => {
    if (tipRef.current) setTip(null);
    return false;
  }), [registerCancel]);
  useEffect(() => () => { if (tipTimer.current) clearTimeout(tipTimer.current); }, []);

  // ------------------------------------------------------------------------------------------------ pointer

  const local = (event: { clientX: number; clientY: number }) => {
    const rect = wrap.current?.getBoundingClientRect();
    return { x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) };
  };
  const hitAt = (x: number, y: number) => {
    const s = latest.current;
    const g = viewsGeometry(s.pane, s.scrollTop, s.views);
    const selectedRow = s.views.findIndex((v) => s.selection.includes(v.key));
    return hitTest({
      geometry: g, view: s.view, model: s.model, stores: s.views.map((v) => v.store), selectedRow: selectedRow >= 0 ? selectedRow : null,
      cursors: s.cursors, markers: s.markers,
    }, x, y);
  };

  const hoverTip = (x: number, y: number) => {
    const s = latest.current;
    const hit = hitAt(x, y);
    const row = hit.row !== undefined ? s.views[hit.row] : undefined;
    if (!row || row.kind !== "signal" || !row.store || row.store.n === 0) { setTip(null); return; }
    const t = nearestTick(hit.time);
    const i = changeAt(s.model.times, row.store, t);
    const lines = [fill(S.hoverAt, { time: formatTime(t, s.model.timescale, { significant: timeDigits(t, s.view.to - s.view.from) }) })];
    if (i < 0) lines.push(fill(S.hoverValue, { name: row.label, value: "x" }), S.hoverNoChange);
    else {
      lines.push(fill(S.hoverValue, { name: row.label, value: formatValue(row.store, row.width, i, row.radix, row.names) }));
      const at = s.model.times[row.store.ts[i]!]!;
      lines.push(fill(S.hoverChanged, { ago: formatTime(t - at, s.model.timescale) }));
      let same = 1;
      while (i - same >= 0 && row.store.ts[i - same] === row.store.ts[i] && same < 64) same++;
      if (same > 1) lines.push(fill(S.hoverGlitch, { n: same }));
    }
    if (hit.density) lines.push(fill(S.hoverDensity, { n: hit.density.count }));
    setTip({ x, y, lines });
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const { x, y } = local(event);
    drag.current = { x0: x, y0: y, lastX: x, moved: false, region: latest.current.pointerMode === "region" || event.ctrlKey };
    const grabbed = event.ctrlKey ? null : hitAt(x, y);
    if (grabbed && grabbed.region === "marker" && grabbed.marker !== undefined) drag.current.marker = grabbed.marker;
    try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* a synthetic pointer */ }
    setTip(null);
  };
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const { x, y } = local(event);
    const d = drag.current;
    if (d) {
      if (!d.moved && Math.abs(x - d.x0) < CLICK_SLOP_PX && Math.abs(y - d.y0) < CLICK_SLOP_PX) return;
      d.moved = true;
      if (d.marker !== undefined) {
        // A grabbed marker follows the pointer; the list stays in time order, so the index of the dragged one is found again.
        const list = store.getState().markers;
        const grabbed = list[d.marker];
        if (grabbed) {
          const at = nearestTick(xToTime(latest.current.view, latest.current.pane.width, x));
          const next = moveMarker(list, d.marker, at);
          store.dispatch({ type: "markers/set", markers: next });
          d.marker = Math.max(0, next.findIndex((m) => m.time === at && m.name === grabbed.name));
          store.dispatch(digitalActions.selectMarker(d.marker));
        }
        return;
      }
      if (d.region) setBox({ x0: d.x0, y0: RULER_HEIGHT, x1: x, y1: latest.current.pane.height });
      else { store.dispatch({ type: "view/pan", px: x - d.lastX }); d.lastX = x; }
      return;
    }
    setHover({ x, y });
    if (tipTimer.current) clearTimeout(tipTimer.current);
    tipTimer.current = setTimeout(() => hoverTip(x, y), HOVER_DELAY_MS);
  };
  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    const { x, y } = local(event);
    setBox(null);
    const s = latest.current;
    if (d.marker !== undefined) {
      // A click on a marker flag selects it (rows and a marker are never selected together); a drag has moved it already.
      if (!d.moved) { store.dispatch({ type: "select", keys: [], anchor: null }); store.dispatch(digitalActions.selectMarker(d.marker)); }
      return;
    }
    if (d.moved) {
      if (d.region && Math.abs(x - d.x0) >= CLICK_SLOP_PX) store.dispatch({ type: "view/region", t0: xToTime(s.view, s.pane.width, d.x0), t1: xToTime(s.view, s.pane.width, x) });
      return;
    }
    const hit = hitAt(x, y);
    if (hit.region === "gutter") return;
    const time = s.cursors.snap && hit.edge ? hit.edge.time : nearestTick(hit.time);
    store.dispatch({ type: "cursor/set", time, which: event.shiftKey ? "b" : "a" });
  };
  const onPointerLeave = () => {
    if (tipTimer.current) clearTimeout(tipTimer.current);
    if (!drag.current) { setHover(null); setTip(null); }
  };

  const cursorValue = cursors[cursors.active] ?? cursors.a ?? cursors.b;
  return (
    <div
      ref={wrap} data-own-zoom="" className="wave-pane" data-region-mode={pointerMode === "region" ? true : undefined}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerLeave={onPointerLeave}
      onContextMenu={(event) => event.preventDefault()}
    >
      <canvas ref={waveCanvas} className="wave-canvas" role="img" aria-label={props.name} />
      <canvas ref={overlayCanvas} className="wave-overlay" aria-hidden="true" />
      <CursorSlider min={0} max={model.endTime} now={cursorValue ?? 0} text={props.sliderText} />
      {tip ? (
        <div role="tooltip" className="wave-tooltip" style={{ left: Math.min(tip.x + 12, Math.max(0, pane.width - 160)), top: tip.y + 14 }}>
          {tip.lines.map((line, i) => <div key={i}>{line}</div>)}
        </div>
      ) : null}
    </div>
  );
}
