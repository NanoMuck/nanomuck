/**
 * The overview strip (NAV-08, docs/WAVEFORM_V2.md 3.1): 28 px under the rows with the whole trace, the changes per bucket of
 * the displayed rows, the visible window and the cursors and markers as ticks. A click centres the view, dragging the window
 * pans, dragging an end of it zooms. It is one focusable control, `role="scrollbar"`, whose value is the position of the window
 * as a percentage; the arrow keys pan, Page keys pan by a window, Home and End go to the ends. Hidden under 300 px of height.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { DigitalModel, Store } from "../../model/types";
import { lowerBound } from "../../query/digital";
import type { CanvasLike } from "../../render/contract";
import { observeSize } from "../../render/frame";
import { isForcedColors, observeTheme, readFont, readPalette } from "../../render/palette";
import { HANDLE_PX, drawOverview } from "../../render/overview";
import type { RowView } from "../../state/selectors";
import { useWaveSelector, type WaveStore } from "../../state/store";
import { OVERVIEW_HEIGHT } from "../../view/layout";
import { S, fill } from "../strings";

/** The strip is hidden when the document is lower than this (CSS px). */
export const OVERVIEW_MIN_DOCUMENT_HEIGHT = 300;
export const OVERVIEW_BUCKETS = 240;

/** Changes per bucket of time over `stores`: two binary searches per bucket and row, never a pass over the changes. */
export function bucketCounts(times: Float64Array, stores: readonly Store[], start: number, end: number, n: number): Float32Array {
  const counts = new Float32Array(n);
  const span = Math.max(1e-9, end - start);
  for (const store of stores) {
    let previous = 0;
    for (let i = 1; i <= n; i++) {
      const edge = i === n ? store.n : lowerBound(times, store, start + (span * i) / n);
      counts[i - 1] = counts[i - 1]! + (edge - previous);
      previous = edge;
    }
  }
  return counts;
}

const clamp = (value: number, lo: number, hi: number): number => (value < lo ? lo : value > hi ? hi : value);

export function Overview(props: { store: WaveStore; model: DigitalModel; views: readonly RowView[]; gap: number; hidden?: boolean }) {
  const { store, model } = props;
  const view = useWaveSelector(store, (s) => s.view);
  const bounds = useWaveSelector(store, (s) => s.bounds);
  const cursors = useWaveSelector(store, (s) => s.cursors);
  const markers = useWaveSelector(store, (s) => s.markers);
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const [theme, setTheme] = useState(0);
  const drag = useRef<{ mode: "pan" | "left" | "right"; grab: number } | null>(null);

  const stores = useMemo(() => props.views.filter((v) => v.kind === "signal" && v.bitOf === undefined && !v.missing && v.store !== null).map((v) => v.store!), [props.views]);
  const buckets = useMemo(() => bucketCounts(model.times, stores, bounds.start, bounds.end, OVERVIEW_BUCKETS), [model.times, stores, bounds.start, bounds.end]);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return undefined;
    const stopSize = observeSize(el, (size) => setWidth(size.cssWidth));
    const stopTheme = observeTheme(() => setTheme((n) => n + 1));
    return () => { stopSize(); stopTheme(); };
  }, []);

  const span = Math.max(1e-9, bounds.end - bounds.start);
  const xOf = (t: number): number => ((t - bounds.start) / span) * width;

  useEffect(() => {
    const el = canvas.current;
    const root = wrap.current;
    if (!el || !root) return;
    if (props.hidden === true) { el.width = 0; el.height = 0; return; }
    if (width <= 0) return;
    const dpr = (typeof window !== "undefined" ? window.devicePixelRatio : 1) || 1;
    el.width = Math.max(1, Math.round(width * dpr));
    el.height = Math.max(1, Math.round(OVERVIEW_HEIGHT * dpr));
    const ctx = el.getContext("2d") as unknown as (CanvasLike & { setTransform?(a: number, b: number, c: number, d: number, e: number, f: number): void }) | null;
    if (!ctx) return;
    ctx.setTransform?.(dpr, 0, 0, dpr, 0, 0);
    const style = getComputedStyle(root);
    drawOverview(ctx, {
      layer: "overview", width, height: OVERVIEW_HEIGHT, dpr, palette: readPalette(style), font: readFont(style), forcedColors: isForcedColors(), buckets,
      window: { x0: xOf(view.from), x1: xOf(view.to) },
      cursors: [
        ...(cursors.a !== null ? [{ x: xOf(cursors.a), second: false }] : []),
        ...(cursors.b !== null ? [{ x: xOf(cursors.b), second: true }] : []),
      ],
      markers: markers.map((marker) => xOf(marker.time)), flag: null,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- xOf is a function of width and bounds, which are listed
  }, [width, buckets, view.from, view.to, bounds.start, bounds.end, cursors.a, cursors.b, markers, theme, props.hidden]);

  const timeAt = (clientX: number): number => {
    const rect = wrap.current?.getBoundingClientRect();
    const x = clamp(clientX - (rect?.left ?? 0), 0, Math.max(1, width));
    return bounds.start + (x / Math.max(1, width)) * span;
  };
  const room = Math.max(1e-9, span - (view.to - view.from));
  const percent = clamp(Math.round((100 * (view.from - bounds.start)) / room), 0, 100);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const rect = wrap.current?.getBoundingClientRect();
    const x = event.clientX - (rect?.left ?? 0);
    const current = store.getState().view;
    const t = timeAt(event.clientX);
    const x0 = xOf(current.from);
    const x1 = xOf(current.to);
    if (Math.abs(x - x0) <= HANDLE_PX) drag.current = { mode: "left", grab: 0 };
    else if (Math.abs(x - x1) <= HANDLE_PX) drag.current = { mode: "right", grab: 0 };
    else if (x > x0 && x < x1) drag.current = { mode: "pan", grab: t - current.from };
    else {
      const half = (current.to - current.from) / 2;
      store.dispatch({ type: "view/set", view: { from: t - half, to: t + half }, record: true });
      drag.current = { mode: "pan", grab: half };
    }
    try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* a synthetic pointer */ }
    wrap.current?.focus();
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const t = timeAt(event.clientX);
    const current = store.getState().view;
    if (d.mode === "pan") { const from = t - d.grab; store.dispatch({ type: "view/set", view: { from, to: from + (current.to - current.from) } }); }
    else if (d.mode === "left") store.dispatch({ type: "view/set", view: { from: Math.min(t, current.to - 1), to: current.to } });
    else store.dispatch({ type: "view/set", view: { from: current.from, to: Math.max(t, current.from + 1) } });
  };
  const onPointerUp = () => { drag.current = null; };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const fraction = event.key === "ArrowLeft" ? -0.1 : event.key === "ArrowRight" ? 0.1 : event.key === "PageUp" ? -0.9 : event.key === "PageDown" ? 0.9 : 0;
    if (fraction !== 0) { event.preventDefault(); store.dispatch({ type: "view/pan", fraction, record: true }); return; }
    if (event.key === "Home" || event.key === "End") { event.preventDefault(); store.dispatch({ type: "view/edge", edge: event.key === "Home" ? "start" : "end" }); }
  };

  return (
    <div className="wave-overview-row" style={{ paddingLeft: props.gap }}>
      <div
        ref={wrap} className="wave-overview" role="scrollbar" tabIndex={0} aria-label={S.digital.overview.label} aria-orientation="horizontal"
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={fill(S.digital.overview.position, { n: percent })}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onKeyDown={onKeyDown}
      >
        <canvas ref={canvas} className="wave-overview-canvas" aria-hidden="true" style={{ width: Math.max(0, width), height: OVERVIEW_HEIGHT }} />
      </div>
    </div>
  );
}
