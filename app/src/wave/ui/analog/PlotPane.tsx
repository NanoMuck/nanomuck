/**
 * The plot pane (AXS-07, MRK-08; docs/WAVEFORM_V2.md 3.2, 5.6): one canvas for the lanes and the ruler and one overlay for the
 * cursors, and the pointer and wheel map of the analog plot: click places cursor A, Shift+click B, cursors drag, a drag pans
 * (Zoom mode: draws a box; Ctrl+drag always does), Ctrl+wheel and pinch zoom x at the pointer, a plain wheel zooms x while the
 * lanes fit and scrolls them when they do not, the wheel over an axis zooms that lane's y, Shift+wheel pans, a double-click
 * autoscales everything and fits x, a click on an axis opens its range.
 */
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { CanvasLike, StatsPublisher } from "../../render/contract";
import { drawAnalog, drawCursorDots, type CursorDot } from "../../render/analog";
import { createCanvasLayer, manageVisibility, observeSize, scheduleFrame, type CanvasContextHost, type CanvasLayer, type FrameEnv, type FrameScheduler } from "../../render/frame";
import { drawOverlay } from "../../render/overlay";
import { isForcedColors, observeTheme, readFont, readPalette } from "../../render/palette";
import { drawRuler } from "../../render/ruler";
import { analogActions, type AnalogSliceState } from "../../state/slices/analog";
import type { WaveStore } from "../../state/store";
import { formatSI } from "../../view/units";
import { RULER_HEIGHT } from "../../view/layout";
import { CLICK_SLOP_PX, wheelDeltaPx, wheelPanPixels, wheelSpanFactor } from "../../view/viewport";
import { buildPlotFrame, coordinate, displayAtY, GUTTER, layoutPlot, plotWidth, readAt, yOf, LOGIC_ROW, type DrawnLane, type PlotData, type PlotExtension, type PlotFrame } from "./plot";
import { zoomRange } from "./scale";

/** Wheel events closer together than this are one gesture: one history step. */
export const WHEEL_BURST_MS = 300;
const CURSOR_GRAB_PX = 5;

type Ctx = CanvasLike & { setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void };

interface Drag {
  kind: "pan" | "box" | "cursor" | "axis" | "click";
  x0: number;
  y0: number;
  x: number;
  moved: boolean;
  shift: boolean;
  which?: "a" | "b";
  lane?: DrawnLane | undefined;
}

export interface PlotPaneProps {
  /** Overlaid runs and measurement levels (W5b); a new object repaints the traces. */
  extension?: PlotExtension | undefined;
  data: PlotData;
  store: WaveStore;
  state: AnalogSliceState;
  publisher: StatsPublisher | null;
  frameEnv?: FrameEnv | undefined;
  hidden: boolean;
  name: string;
  slider: ReactNode;
  onAxis(laneId: string): void;
  registerCancel(order: number, cancel: () => boolean): () => void;
  /** The drawn lanes of the last frame (the axis popover reads the range on screen from it). */
  onFrame(frame: PlotFrame): void;
}

export function PlotPane(props: PlotPaneProps) {
  const { data, store, state } = props;
  const wrap = useRef<HTMLDivElement>(null);
  const plotCanvas = useRef<HTMLCanvasElement>(null);
  const overCanvas = useRef<HTMLCanvasElement>(null);
  const scheduler = useRef<FrameScheduler | null>(null);
  const layers = useRef<{ plot: CanvasLayer<Ctx>; over: CanvasLayer<Ctx> } | null>(null);
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const drag = useRef<Drag | null>(null);
  const frameRef = useRef<PlotFrame | null>(null);
  const sizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  const lastWheel = useRef(-Infinity);
  const latest = useRef({ data, state, box, publisher: props.publisher, hidden: props.hidden, onFrame: props.onFrame, extension: props.extension });
  useLayoutEffect(() => { latest.current = { data, state, box, publisher: props.publisher, hidden: props.hidden, onFrame: props.onFrame, extension: props.extension }; });

  useEffect(() => {
    const plotEl = plotCanvas.current, overEl = overCanvas.current, root = wrap.current;
    if (!plotEl || !overEl || !root) return undefined;
    const open = (canvas: CanvasContextHost): Ctx | null => (canvas as unknown as HTMLCanvasElement).getContext("2d") as unknown as Ctx | null;
    const plot = createCanvasLayer<Ctx>(plotEl as unknown as CanvasContextHost, { getContext: open, onContextLost: () => sched.invalidate("size"), onContextRestored: () => sched.invalidate("size", "rows") });
    const over = createCanvasLayer<Ctx>(overEl as unknown as CanvasContextHost, { getContext: open, onContextRestored: () => sched.invalidate("cursor") });
    layers.current = { plot, over };
    /** What the plot layer shows; null after a resize or a theme change. */
    let previous: unknown[] | null = null;
    const sched = scheduleFrame((_kinds, info) => {
      const s = latest.current;
      const ctx = plot.context(), octx = over.context(), size = plot.size;
      if (!ctx || !octx || !size) return;
      const t0 = performance.now();
      const style = getComputedStyle(root);
      const palette = readPalette(style), font = readFont(style), forcedColors = isForcedColors();
      const base = { width: size.cssWidth, height: size.cssHeight, dpr: size.scaleX, palette, font, forcedColors };
      const a = s.state;
      const view = a.zoom.present.x;
      const xScale = a.edits.present.xScale;
      const layout = layoutPlot(s.data, a, size.cssHeight - RULER_HEIGHT);
      const scroll = Math.min(a.scroll, layout.maxScroll);
      // The traces are redrawn only when something they show changed: a cursor move repaints the overlay alone.
      const key = [s.data, a.edits.present, a.zoom.present, a.selected, a.focus, scroll, size.width, size.height, palette.bg, palette.trace1, font.size, forcedColors, s.extension];
      const same = previous !== null && key.every((v, i) => Object.is(v, previous![i]));
      let frame = frameRef.current;
      if (!same || !frame) {
        const mono = `${font.size}px ${font.mono}`;
        frame = buildPlotFrame(s.data, layout, {
          x: view, xScale, zoomY: a.zoom.present.y, width: size.cssWidth, top: RULER_HEIGHT - scroll, bottom: size.cssHeight, selected: a.selected, focus: a.focus, extension: s.extension,
          measure: (text) => { ctx.font = mono; return ctx.measureText(text).width; },
        });
        drawAnalog(ctx, { ...base, layer: "analog", lanes: frame.lanes, grid: frame.grid, gutter: GUTTER });
        drawRuler(ctx, { ...base, height: RULER_HEIGHT, layer: "ruler", ticks: frame.ruler, unit: frame.rulerUnit });
        previous = key;
        frameRef.current = frame;
        s.onFrame(frame);
      }
      const pw = plotWidth(size.cssWidth);
      const u0 = coordinate(xScale, view.from), u1 = coordinate(xScale, view.to);
      const px = (x: number) => GUTTER + ((coordinate(xScale, x) - u0) / (u1 - u0)) * pw;
      const cursors = (["a", "b"] as const).flatMap((which) => {
        const at = a.cursors[which];
        if (at === null) return [];
        const x = px(at);
        return x >= GUTTER - 0.5 && x <= size.cssWidth + 0.5 ? [{ x, label: `${which.toUpperCase()} ${formatSI(at, a.xUnit, 6)}`, active: a.cursors.active === which, second: which === "b", at }] : [];
      });
      drawOverlay(octx, { ...base, layer: "overlay", cursors, markers: [], ...(s.box ? { selection: s.box } : {}) });
      const dots: CursorDot[] = [];
      for (const cursor of cursors) for (const lane of frame.drawn) {
        if (lane.box.lane.logic) continue;
        for (const trace of lane.box.traces) {
          const reading = readAt(s.data, trace.name, lane.box.scale, xScale, cursor.at);
          const y = yOf({ y: lane.y, height: lane.box.height, range: lane.range }, reading.display);
          if (y === y && y >= Math.max(lane.y, RULER_HEIGHT) && y <= lane.y + lane.box.height) dots.push({ x: cursor.x, y, hollow: !reading.exact, color: trace.color });
        }
      }
      drawCursorDots(octx, dots, palette, forcedColors);
      const p = s.publisher;
      if (p) {
        p.set("frames", info.frame); p.set("lastDrawMs", Math.round((performance.now() - t0) * 100) / 100); p.set("rowsDrawn", frame.lanes.length);
        p.set("columnsQueried", same ? 0 : frame.columns); p.set("probes", 0); p.set("labels", frame.ruler.length);
        p.set("changes", s.data.x.length); p.set("modelBytes", s.data.model.stats.modelBytes); p.set("loadMs", s.data.model.stats.loadMs);
      }
    }, props.frameEnv);
    scheduler.current = sched;

    const stopSize = observeSize(root, (size) => {
      sizeRef.current = { width: size.cssWidth, height: size.cssHeight };
      if (latest.current.hidden) return;
      plot.resize(size); over.resize(size);
      previous = null;
      sched.invalidate("size");
    });
    const stopTheme = observeTheme(() => { previous = null; sched.invalidate("theme"); });
    const stopVisibility = manageVisibility(sched, [plot, over]);

    // The wheel needs preventDefault, which React's passive listener cannot do.
    const onWheel = (event: WheelEvent) => {
      const s = latest.current.state;
      const point = pointOf(root, event);
      const width = sizeRef.current.width;
      const now = performance.now();
      const record = now - lastWheel.current > WHEEL_BURST_MS;
      lastWheel.current = now;
      event.preventDefault();
      const lane = laneAt(frameRef.current, point.y);
      if (point.x < GUTTER && lane && !lane.box.lane.logic) {
        const at = { y: lane.y, height: lane.box.height, range: lane.range };
        const range = zoomRange(lane.range, wheelSpanFactor(event), displayAtY(at, point.y));
        store.dispatch(analogActions.zoomY(lane.box.id, range, record));
        return;
      }
      const fraction = (point.x - GUTTER) / plotWidth(width);
      const zoom = () => store.dispatch(analogActions.zoom(wheelSpanFactor(event), Math.min(1, Math.max(0, fraction)), record));
      if (event.ctrlKey) { zoom(); return; }
      if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) { store.dispatch(analogActions.panPx(wheelPanPixels(event), plotWidth(width), record)); return; }
      const layout = layoutPlot(latest.current.data, s, sizeRef.current.height - RULER_HEIGHT);
      if (layout.maxScroll > 0) store.dispatch(analogActions.scroll(Math.min(layout.maxScroll, s.scroll + wheelDeltaPx(event)))); else zoom();
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      root.removeEventListener("wheel", onWheel);
      stopSize(); stopTheme(); stopVisibility();
      sched.dispose(); plot.dispose(); over.dispose();
      scheduler.current = null; layers.current = null; frameRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- made once; everything it reads goes through `latest`
  }, [store, props.frameEnv]);

  useEffect(() => { scheduler.current?.invalidate("rows", "time", "cursor"); }, [data, state, box, props.extension]);

  useEffect(() => {
    const sched = scheduler.current, l = layers.current;
    if (!sched || !l) return;
    if (props.hidden) { sched.suspend(); l.plot.release(); l.over.release(); } else { l.plot.restore(); l.over.restore(); sched.resume(); }
  }, [props.hidden]);

  // Esc drops a box that is being drawn before anything else.
  useEffect(() => props.registerCancel(0, () => { if (drag.current?.kind !== "box") return false; drag.current = null; setBox(null); return true; }), [props.registerCancel]); // eslint-disable-line react-hooks/exhaustive-deps

  const valueAtPx = (x: number): number => {
    const s = latest.current.state;
    const view = s.zoom.present.x;
    const log = s.edits.present.xScale === "log";
    const u0 = coordinate(s.edits.present.xScale, view.from), u1 = coordinate(s.edits.present.xScale, view.to);
    const u = u0 + ((x - GUTTER) / plotWidth(sizeRef.current.width)) * (u1 - u0);
    return log ? Math.pow(10, u) : u;
  };
  const cursorNear = (x: number): "a" | "b" | null => {
    const s = latest.current.state;
    const view = s.zoom.present.x;
    const scale = s.edits.present.xScale;
    const u0 = coordinate(scale, view.from), u1 = coordinate(scale, view.to);
    for (const which of ["b", "a"] as const) {
      const at = s.cursors[which];
      if (at !== null && Math.abs(GUTTER + ((coordinate(scale, at) - u0) / (u1 - u0)) * plotWidth(sizeRef.current.width) - x) <= CURSOR_GRAB_PX) return which;
    }
    return null;
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.button !== 1) return;
    const root = wrap.current!;
    const { x, y } = pointOf(root, event.nativeEvent);
    const lane = laneAt(frameRef.current, y);
    const near = event.button === 0 && x >= GUTTER ? cursorNear(x) : null;
    const kind: Drag["kind"] = x < GUTTER ? "axis" : y < RULER_HEIGHT ? "click"
      : near && !event.ctrlKey ? "cursor" : event.button === 0 && (event.ctrlKey || latest.current.state.mode === "region") ? "box" : "pan";
    drag.current = { kind, x0: x, y0: y, x, moved: false, shift: event.shiftKey, lane, ...(near ? { which: near } : {}) };
    try { root.setPointerCapture(event.pointerId); } catch { /* jsdom, or a pointer that is gone */ }
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const { x, y } = pointOf(wrap.current!, event.nativeEvent);
    const first = !d.moved && Math.hypot(x - d.x0, y - d.y0) >= CLICK_SLOP_PX;
    if (first) d.moved = true;
    if (!d.moved) return;
    if (d.kind === "pan") {
      if (first) store.dispatch(analogActions.mark());
      store.dispatch(analogActions.panPx(x - d.x, plotWidth(sizeRef.current.width)));
    } else if (d.kind === "box") {
      const lane = d.lane;
      const clamp = (v: number) => (lane ? Math.min(lane.y + lane.box.height, Math.max(lane.y, v)) : v);
      setBox({ x0: d.x0, y0: clamp(d.y0), x1: Math.max(GUTTER, x), y1: clamp(y) });
    } else if (d.kind === "cursor") store.dispatch(analogActions.cursor(d.which!, valueAtPx(x)));
    d.x = x;
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    setBox(null);
    if (!d) return;
    const { x, y } = pointOf(wrap.current!, event.nativeEvent);
    if (d.kind === "box" && d.moved) {
      const lane = d.lane;
      const clamp = (v: number) => (lane ? Math.min(lane.y + lane.box.height, Math.max(lane.y, v)) : v);
      const y0 = clamp(d.y0), y1 = clamp(y);
      const at = lane ? { y: lane.y, height: lane.box.height, range: lane.range } : null;
      const range = lane && at && !lane.box.lane.logic && Math.abs(y1 - y0) >= 8 && Math.abs(y1 - y0) < lane.box.height - 2
        ? { laneId: lane.box.id, range: [displayAtY(at, Math.max(y0, y1)), displayAtY(at, Math.min(y0, y1))] as const } : undefined;
      if (Math.abs(x - d.x0) >= CLICK_SLOP_PX) store.dispatch(analogActions.region(valueAtPx(Math.max(GUTTER, Math.min(d.x0, x))), valueAtPx(Math.max(d.x0, x)), range));
      return;
    }
    if (d.moved) return;
    if (d.kind === "axis") { if (d.lane && !d.lane.box.lane.logic) props.onAxis(d.lane.box.id); return; }
    if (d.lane) {
      store.dispatch(analogActions.focus(d.lane.box.id));
      if (d.lane.box.lane.logic) { const trace = d.lane.box.traces[Math.floor((y - d.lane.y) / LOGIC_ROW)]; if (trace) store.dispatch(analogActions.select(trace.name)); }
    }
    store.dispatch(analogActions.cursor(d.shift ? "b" : "a", valueAtPx(Math.max(GUTTER, x))));
  };

  return (
    <div
      ref={wrap} data-own-zoom="" className="wave-pane wave-plot" data-mode={state.mode}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
      onPointerCancel={() => { drag.current = null; setBox(null); }}
      onDoubleClick={(event) => { if (pointOf(wrap.current!, event.nativeEvent).x >= GUTTER) store.dispatch(analogActions.autoscale(true)); }}
    >
      <canvas ref={plotCanvas} className="wave-canvas-layer" role="img" aria-label={props.name} />
      <canvas ref={overCanvas} className="wave-canvas-layer wave-overlay" aria-hidden="true" />
      {props.slider}
    </div>
  );
}

function pointOf(root: Element, event: { clientX: number; clientY: number }): { x: number; y: number } {
  const rect = root.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function laneAt(frame: PlotFrame | null, y: number): DrawnLane | undefined {
  return y < RULER_HEIGHT ? undefined : frame?.drawn.find((lane) => y >= lane.y && y < lane.y + lane.box.height);
}
