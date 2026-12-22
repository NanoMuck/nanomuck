/**
 * Cursors, named markers and the failure flag as numbers, snapping, and the input of the overlay layer (MRK-01, MRK-02,
 * MRK-03; docs/WAVEFORM_V2.md 3.1, 4.3, 5.6).
 *
 * The saved view holds times as decimal strings (`ViewCursors`, `ViewMarker`); the drawing and the hit test want numbers in
 * ticks, converted here in one place. Snapping is a binary search per row: a click lands on a change of the selected row
 * (or, with no row selected, of any displayed row) when one lies within 6 px, else on the nearest tick (MRK-01).
 */
import type { TimeScale, ViewCursors, ViewMarker, Store } from "../model/types";
import { formatTime, tickText, timeDigits, timeFromText } from "../model/time";
import { lowerBound, type ProbeCounter } from "../query/digital";
import { LIMITS } from "../parse/limits";
import { S, fill } from "../ui/strings";
import type { FrameBase, OverlayCursor, OverlayDrawInput } from "../render/contract";
import { timeToX, type TimeRange } from "./viewport";

export interface Cursors {
  a: number | null;
  b: number | null;
  active: "a" | "b";
  snap: boolean;
}

export interface Marker {
  name: string;
  /** Ticks. */
  time: number;
}

/** MRK-01: a change within this many px of the pointer wins over the nearest tick. */
export const SNAP_PX = 6;

export function cursorsFromView(view: ViewCursors): Cursors {
  const read = (text: string | null): number | null => {
    if (text === null) return null;
    const value = timeFromText(text);
    return Number.isFinite(value) ? value : null;
  };
  return { a: read(view.a), b: read(view.b), active: view.active, snap: view.snap };
}

export function cursorsToView(cursors: Cursors): ViewCursors {
  return {
    a: cursors.a === null ? null : tickText(cursors.a),
    b: cursors.b === null ? null : tickText(cursors.b),
    active: cursors.active,
    snap: cursors.snap,
  };
}

export function markersFromView(list: readonly ViewMarker[]): Marker[] {
  const out: Marker[] = [];
  for (const entry of list) {
    const time = timeFromText(entry.time);
    if (Number.isFinite(time)) out.push({ name: entry.name, time });
  }
  return out.sort((x, y) => x.time - y.time);
}

export function markersToView(markers: readonly Marker[]): ViewMarker[] {
  return markers.map((marker) => ({ name: marker.name, time: tickText(marker.time) }));
}

/** The markers with `marker` added in time order, or null at the limit (200). */
export function addMarker(markers: readonly Marker[], marker: Marker, limit = LIMITS.maxViewMarkers): Marker[] | null {
  if (markers.length >= limit) return null;
  const at = markers.findIndex((m) => m.time > marker.time);
  const out = markers.slice();
  out.splice(at < 0 ? out.length : at, 0, marker);
  return out;
}

export function removeMarker(markers: readonly Marker[], index: number): Marker[] {
  return markers.filter((_, i) => i !== index);
}

export function renameMarker(markers: readonly Marker[], index: number, name: string): Marker[] {
  return markers.map((m, i) => (i === index ? { ...m, name } : m));
}

export function moveMarker(markers: readonly Marker[], index: number, time: number): Marker[] {
  const moved = markers.map((m, i) => (i === index ? { ...m, time } : m));
  return moved.sort((x, y) => x.time - y.time);
}

/** The marker nearest to `t` within `tolerance` ticks, as an index, or -1. */
export function nearestMarker(markers: readonly Marker[], t: number, tolerance: number): number {
  let best = -1;
  let bestDistance = tolerance;
  markers.forEach((m, i) => {
    const d = Math.abs(m.time - t);
    if (d <= bestDistance) { best = i; bestDistance = d; }
  });
  return best;
}

/**
 * The time of the change nearest to `t` among `stores`, when it is within `tolerancePx` of it at `pxPerTick`; else null.
 * Two probes of one binary search per store, counted in `counter` (B13).
 */
export function snapToChange(
  times: Float64Array, stores: readonly Store[], t: number, pxPerTick: number, tolerancePx = SNAP_PX, counter?: ProbeCounter,
): number | null {
  if (!(pxPerTick > 0)) return null;
  const tolerance = tolerancePx / pxPerTick;
  let best: number | null = null;
  let bestDistance = Infinity;
  for (const store of stores) {
    const i = lowerBound(times, store, t, 0, store.n, counter);
    if (i < store.n) {
      const at = times[store.ts[i]!]!;
      if (at - t < bestDistance) { bestDistance = at - t; best = at; }
    }
    if (i > 0) {
      const at = times[store.ts[i - 1]!]!;
      if (t - at < bestDistance) { bestDistance = t - at; best = at; }
    }
  }
  return best !== null && bestDistance <= tolerance ? best : null;
}

/** Ticks are whole numbers: a cursor that does not snap takes the nearest one. */
export function nearestTick(t: number): number {
  return Math.round(t);
}

export interface OverlayArgs {
  /** Size, ratio, palette, font and the forced-colors flag of the overlay canvas. */
  base: FrameBase;
  view: TimeRange;
  timescale: TimeScale;
  cursors: Cursors;
  markers: readonly Marker[];
  /** The failure flag of a focus request (INT-02): drawn with a triangle head. */
  flag?: Marker | null;
  hover?: { x: number; y: number };
  selection?: { x0: number; y0: number; x1: number; y1: number };
}

/** The overlay layer's input: cursors, markers and the flag that fall inside the pane (a few px of slack keep a line on the edge). */
export function overlayInput(args: OverlayArgs): OverlayDrawInput {
  const { base, view, timescale } = args;
  const inside = (x: number): boolean => x >= -1 && x <= base.width + 1;
  const cursors: OverlayCursor[] = [];
  for (const key of ["a", "b"] as const) {
    const t = args.cursors[key];
    if (t === null) continue;
    const x = timeToX(view, base.width, t);
    if (inside(x)) cursors.push({ x, label: fill(S.cursorFlag, { name: S.cursorNames[key], time: formatTime(t, timescale, { significant: timeDigits(t, view.to - view.from) }) }), active: args.cursors.active === key, second: key === "b" });
  }
  const markers: OverlayDrawInput["markers"] = [];
  for (const marker of args.markers) {
    const x = timeToX(view, base.width, marker.time);
    if (inside(x)) markers.push({ x, name: marker.name, flag: false });
  }
  if (args.flag) {
    const x = timeToX(view, base.width, args.flag.time);
    if (inside(x)) markers.push({ x, name: args.flag.name, flag: true });
  }
  return { ...base, layer: "overlay", cursors, markers, hover: args.hover, selection: args.selection };
}
