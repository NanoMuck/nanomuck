/**
 * The common slice of the state (frozen by W3b-1): what every wave document has, digital or analog. Rows and their edits are
 * in a 50-step history; selection, viewport, zoom history, cursors, markers, layout and scrolling are not (SIG-15).
 * The reducer is pure: pane size and trace bounds are part of the state, so a zoom needs nothing from the outside.
 */
import type { Radix, ViewRow, ViewSignalRow } from "../../model/types";
import { clampScroll, scrollToRow, visibleRows } from "../../view/layout";
import type { Cursors, Marker } from "../../view/markers";
import {
  backView, clampRange, emptyHistory, ensureVisible, fit, forwardView, panByFraction, panByPixels, panToEdge, pushView,
  regionRange, sameRange, zoomAboutCursor, zoomAt, zoomToCursors, type TimeRange, type ViewBounds, type ViewHistory,
} from "../../view/viewport";
import type { CoreAction, PointerMode, WaveAction } from "../actions";
import { commit, createHistory, redo, undo, type History } from "../history";
import { flatRows, paneGeometry, rowKeyOf } from "../selectors";

/** What the history tracks: the edit of the view. Lanes and expressions join it with the analog milestones. */
export interface EditState {
  rows: ViewRow[];
}

export const NAME_WIDTH = { min: 96, max: 480, initial: 160 } as const;
export const VALUE_WIDTH = { min: 72, max: 240, initial: 96 } as const;

export interface CommonState {
  mode: "digital" | "analog";
  edits: History<EditState>;
  /** Selected row keys in the order they were selected; the anchor extends with Shift. Not persisted, not in the history. */
  selection: string[];
  anchor: string | null;
  bounds: ViewBounds;
  view: TimeRange;
  /** NAV-03: the last 50 views, for Backspace and Shift+Backspace. */
  zoom: ViewHistory;
  /** The wave pane in CSS px (the canvas): zoom and snap need its width, scrolling its height. */
  pane: { width: number; height: number };
  cursors: Cursors;
  markers: Marker[];
  layout: { nameWidth: number; valueWidth: number };
  scrollTop: number;
  pointerMode: PointerMode;
}

export function initialCommon(mode: "digital" | "analog" = "digital"): CommonState {
  return {
    mode, edits: createHistory<EditState>({ rows: [] }), selection: [], anchor: null, bounds: { start: 0, end: 1 }, view: { from: -0.02, to: 1.02 },
    zoom: emptyHistory(), pane: { width: 0, height: 0 }, cursors: { a: null, b: null, active: "a", snap: true }, markers: [], scrollTop: 0,
    layout: { nameWidth: NAME_WIDTH.initial, valueWidth: VALUE_WIDTH.initial }, pointerMode: "pan",
  };
}

const clamp = (value: number, lo: number, hi: number): number => (value < lo ? lo : value > hi ? hi : value);

function setProp<T extends ViewRow>(row: T, name: string, value: unknown): T {
  const next = { ...row } as Record<string, unknown>;
  if (value === undefined) delete next[name]; else next[name] = value;
  return next as unknown as T;
}

const isDecimal = (radix: Radix | undefined): boolean => radix === "udec" || radix === "sdec";

/** Moves the selected top-level rows one place (Alt+Arrow); null when nothing can move. */
export function moveBlock(rows: readonly ViewRow[], keys: ReadonlySet<string>, delta: -1 | 1): ViewRow[] | null {
  const out = rows.slice();
  let moved = false;
  if (delta < 0) {
    for (let i = 1; i < out.length; i++) {
      if (keys.has(rowKeyOf(out[i]!)) && !keys.has(rowKeyOf(out[i - 1]!))) { const t = out[i - 1]!; out[i - 1] = out[i]!; out[i] = t; moved = true; }
    }
  } else {
    for (let i = out.length - 2; i >= 0; i--) {
      if (keys.has(rowKeyOf(out[i]!)) && !keys.has(rowKeyOf(out[i + 1]!))) { const t = out[i + 1]!; out[i + 1] = out[i]!; out[i] = t; moved = true; }
    }
  }
  return moved ? out : null;
}

function mapSignals(rows: readonly ViewRow[], keys: ReadonlySet<string>, change: (row: Extract<ViewRow, { type: "signal" }>) => ViewRow): ViewRow[] | null {
  let touched = false;
  const apply = (list: readonly ViewRow[]): ViewRow[] => list.map((row) => {
    if (row.type === "group") { const inner = apply(row.rows); return inner.some((r, i) => r !== row.rows[i]) ? { ...row, rows: inner } : row; }
    if (row.type === "signal" && keys.has(rowKeyOf(row))) { const next = change(row); if (next !== row) touched = true; return next; }
    return row;
  });
  const next = apply(rows);
  return touched ? next : null;
}

function withEdit(state: CommonState, rows: ViewRow[] | null): CommonState {
  if (!rows) return state;
  const edits = commit(state.edits, { ...state.edits.present, rows });
  const present = new Set(flatRows(rows).map((r) => r.key));
  const selection = state.selection.filter((k) => present.has(k));
  const scrollTop = clampScroll(paneGeometry({ ...state, edits }));
  return { ...state, edits, selection, anchor: state.anchor && present.has(state.anchor) ? state.anchor : selection[0] ?? null, scrollTop };
}

const signalRows = (rows: readonly ViewRow[]): ViewSignalRow[] =>
  rows.flatMap((row) => (row.type === "group" ? signalRows(row.rows) : row.type === "signal" && row.bitOf === undefined ? [row] : []));

/** SIG-12: a signal gets its colour once, the first of the eight that the fewest rows of `all` have, and takes it along wherever it goes. */
export function withColors(rows: ViewRow[], all: readonly ViewRow[] = rows): ViewRow[] {
  if (signalRows(rows).every((row) => row.color)) return rows;
  const used = Array.from({ length: 8 }, () => 0);
  for (const row of signalRows(all)) if (row.color) used[row.color - 1]!++;
  const give = (list: readonly ViewRow[]): ViewRow[] => list.map((row) => {
    if (row.type === "group") return { ...row, rows: give(row.rows) };
    if (row.type !== "signal" || row.bitOf !== undefined || row.color) return row;
    const at = used.indexOf(Math.min(...used));
    used[at]!++;
    return { ...row, color: at + 1 };
  });
  return give(rows);
}

function widthOf(state: CommonState): number {
  return Math.max(1, state.pane.width);
}

/** A new view; `record` puts the view it replaces on the zoom history. */
function withView(state: CommonState, view: TimeRange, record: boolean): CommonState {
  if (sameRange(view, state.view, 1e-12 * Math.max(1, view.to - view.from))) return state;
  return { ...state, view, zoom: record ? pushView(state.zoom, state.view) : state.zoom };
}

function cursorTime(state: CommonState): number | null {
  return state.cursors[state.cursors.active] ?? state.cursors.a ?? state.cursors.b;
}

export function reduceCommon(state: CommonState, action: WaveAction): CommonState {
  if (action.type.startsWith("ext/")) return state;
  const a = action as CoreAction;
  switch (a.type) {
    case "model/grown": return { ...state, bounds: a.bounds, view: clampRange(state.view, a.bounds, widthOf(state)) };
    case "model/ready": {
      const width = widthOf(state);
      const view = a.view ? clampRange(a.view, a.bounds, width) : fit(a.bounds, width);
      return {
        ...state, edits: createHistory({ rows: withColors(a.rows) }), selection: [], anchor: null, bounds: a.bounds, view, zoom: emptyHistory(),
        cursors: { a: a.cursor, b: null, active: "a", snap: state.cursors.snap }, markers: [], scrollTop: 0,
      };
    }
    case "pane/size": {
      const width = Math.max(0, Math.round(a.width)), height = Math.max(0, Math.round(a.height));
      // A hidden pane (Raw output is shown in its place) has no height: it keeps its last size and comes back with the same rows.
      if (height === 0 || (width === state.pane.width && height === state.pane.height)) return state;
      const next = { ...state, pane: { width, height } };
      const scrolled = { ...next, scrollTop: clampScroll(paneGeometry(next)) };
      // A panel that opens below takes height: the chosen row stays in sight when it was in sight.
      const chosen = state.anchor ?? state.selection[state.selection.length - 1];
      const at = chosen === undefined ? -1 : flatRows(state.edits.present.rows).findIndex((row) => row.key === chosen);
      const shown = visibleRows(paneGeometry(state));
      return at >= shown.first && at < shown.last ? { ...scrolled, scrollTop: scrollToRow(paneGeometry(scrolled), at) } : scrolled;
    }
    case "rows/add": {
      const existing = new Set(flatRows(state.edits.present.rows).map((r) => r.key));
      const added = a.rows.filter((row) => !existing.has(rowKeyOf(row)));
      if (added.length === 0) return state;
      const fresh = withColors(added, [...state.edits.present.rows, ...added]);
      const rows = state.edits.present.rows.slice();
      const at = a.after ? rows.findIndex((row) => rowKeyOf(row) === a.after) : -1;
      rows.splice(at < 0 ? rows.length : at + 1, 0, ...fresh);
      const next = withEdit(state, rows);
      const keys = fresh.map(rowKeyOf);
      return { ...next, selection: keys, anchor: keys[0] ?? null };
    }
    case "rows/remove": {
      const gone = new Set(a.keys);
      const before = flatRows(state.edits.present.rows);
      const drop = (list: readonly ViewRow[]): ViewRow[] => list.filter((row) => !gone.has(rowKeyOf(row))).map((row) => (row.type === "group" ? { ...row, rows: drop(row.rows) } : row));
      const rows = drop(state.edits.present.rows);
      if (flatRows(rows).length === before.length) return state;
      const first = before.findIndex((r) => gone.has(r.key));
      const next = withEdit(state, rows);
      if (next.selection.length > 0) return next;
      const after = flatRows(rows);
      const pick = after[Math.min(Math.max(0, first), after.length - 1)];
      return { ...next, selection: pick ? [pick.key] : [], anchor: pick?.key ?? null };
    }
    case "rows/move": {
      const moved = moveBlock(state.edits.present.rows, new Set(a.keys), a.delta);
      const next = withEdit(state, moved);
      if (!moved || next.selection.length === 0) return next;
      const order = flatRows(moved);
      const top = Math.min(...next.selection.map((k) => order.findIndex((r) => r.key === k)).filter((i) => i >= 0));
      return Number.isFinite(top) ? { ...next, scrollTop: scrollToRow(paneGeometry({ ...next, scrollTop: next.scrollTop }), top) } : next;
    }
    case "rows/radix":
      return withEdit(state, mapSignals(state.edits.present.rows, new Set(a.keys), (row) => {
        const next = setProp(row, "radix", a.radix);
        if (next.radix === row.radix) return row;
        // A curve has one sign: the decimal radix and the scale go together.
        return row.curve && isDecimal(a.radix) ? setProp(next, "signed", a.radix === "sdec" || undefined) : next;
      }));
    case "rows/color": {
      const order = signalRows(state.edits.present.rows).map(rowKeyOf);
      return withEdit(state, mapSignals(state.edits.present.rows, new Set(a.keys), (row) => {
        const next = setProp(row, "color", a.color ?? (Math.max(0, order.indexOf(rowKeyOf(row))) % 8) + 1);
        return next.color === row.color ? row : next;
      }));
    }
    case "rows/curve": {
      const keys = new Set(a.keys);
      const next = withEdit(state, mapSignals(state.edits.present.rows, keys, (row) => {
        const { curve: was, signed: wasSigned, height: wasHeight, ...rest } = row;
        const curve = a.curve === undefined ? was : a.curve;
        // Numbers remember the sign and the height of the curve they were, so a way round ends where it began.
        if (!curve) return was ? setProp(row, "curve", undefined) : row;
        // Decimal numbers say themselves whether they have a sign.
        const signed = a.signed ?? (!was && isDecimal(row.radix) ? row.radix === "sdec" : wasSigned === true);
        const height = a.height ?? wasHeight;
        if (curve === was && signed === (wasSigned === true) && height === wasHeight) return row;
        return { ...rest, ...(isDecimal(row.radix) ? { radix: signed ? "sdec" : "udec" } : {}), curve, ...(signed ? { signed } : {}), ...(height === undefined ? {} : { height }) };
      }));
      const at = next === state ? -1 : flatRows(next.edits.present.rows).findIndex((entry) => keys.has(entry.key));
      return at < 0 ? next : { ...next, scrollTop: scrollToRow(paneGeometry(next), at) };
    }
    case "rows/names":
      return withEdit(state, mapSignals(state.edits.present.rows, new Set([a.key]), (row) => {
        if (a.names === undefined) {
          const cleared = setProp(row, "names", undefined);
          return cleared.radix === "names" ? setProp(cleared, "radix", undefined) : cleared;
        }
        return setProp(setProp(row, "names", a.names), "radix", "names");
      }));
    case "rows/replace": {
      const rows = withColors(a.rows);
      if (a.record === false) {
        const edits = { ...state.edits, present: { ...state.edits.present, rows } };
        return { ...state, edits, selection: [], anchor: null, scrollTop: clampScroll(paneGeometry({ ...state, edits })) };
      }
      return withEdit(state, rows);
    }
    case "select": {
      const known = new Set(flatRows(state.edits.present.rows).map((r) => r.key));
      const keys = a.keys.filter((k) => known.has(k));
      return { ...state, selection: keys, anchor: a.anchor !== undefined ? (a.anchor && known.has(a.anchor) ? a.anchor : null) : keys[keys.length - 1] ?? null };
    }
    case "view/set": return withView(state, clampRange(a.view, state.bounds, widthOf(state)), a.record === true);
    case "view/zoom": {
      const width = widthOf(state);
      const view = a.anchorPx !== undefined ? zoomAt(state.view, a.factor, a.anchorPx, width, state.bounds) : zoomAboutCursor(state.view, a.factor, cursorTime(state), width, state.bounds);
      return withView(state, view, true);
    }
    case "view/pan": {
      const width = widthOf(state);
      const view = a.px !== undefined ? panByPixels(state.view, a.px, width, state.bounds) : panByFraction(state.view, a.fraction ?? 0, width, state.bounds);
      return withView(state, view, a.record === true);
    }
    case "view/edge": return withView(state, panToEdge(state.view, a.edge, widthOf(state), state.bounds), true);
    case "view/fit": return withView(state, fit(state.bounds, widthOf(state)), true);
    case "view/region": return withView(state, regionRange(a.t0, a.t1, widthOf(state), state.bounds), true);
    case "view/cursors": return withView(state, zoomToCursors(state.view, state.cursors.a, state.cursors.b, widthOf(state), state.bounds), true);
    case "view/back": {
      const step = backView(state.zoom, state.view);
      return step ? { ...state, view: step.view, zoom: step.history } : state;
    }
    case "view/forward": {
      const step = forwardView(state.zoom, state.view);
      return step ? { ...state, view: step.view, zoom: step.history } : state;
    }
    case "cursor/set": {
      const which = a.which ?? "a";
      const time = a.time === null ? null : Math.round(a.time);
      const cursors: Cursors = { ...state.cursors, [which]: time, active: time === null ? (which === "b" ? "a" : state.cursors.active) : which };
      let view = state.view;
      if (a.reveal && time !== null) view = ensureVisible(state.view, time, widthOf(state), state.bounds, 0.1);
      return { ...state, cursors, view };
    }
    case "cursor/snap": return { ...state, cursors: { ...state.cursors, snap: a.on ?? !state.cursors.snap } };
    case "markers/set": return { ...state, markers: a.markers };
    case "layout":
      return {
        ...state, layout: {
          nameWidth: clamp(Math.round(a.nameWidth ?? state.layout.nameWidth), NAME_WIDTH.min, NAME_WIDTH.max),
          valueWidth: clamp(Math.round(a.valueWidth ?? state.layout.valueWidth), VALUE_WIDTH.min, VALUE_WIDTH.max),
        },
      };
    case "scroll": {
      const top = clampScroll(paneGeometry(state), a.top);
      return top === state.scrollTop ? state : { ...state, scrollTop: top };
    }
    case "scroll/reveal": {
      const top = scrollToRow(paneGeometry(state), a.index);
      return top === state.scrollTop ? state : { ...state, scrollTop: top };
    }
    case "history/undo": case "history/redo": {
      const edits = a.type === "history/undo" ? undo(state.edits) : redo(state.edits);
      if (!edits) return state;
      const present = new Set(flatRows(edits.present.rows).map((r) => r.key));
      const selection = state.selection.filter((k) => present.has(k));
      return { ...state, edits, selection, anchor: state.anchor && present.has(state.anchor) ? state.anchor : selection[0] ?? null, scrollTop: clampScroll(paneGeometry({ ...state, edits })) };
    }
    case "pointer/mode": return a.mode === state.pointerMode ? state : { ...state, pointerMode: a.mode };
    default: return state;
  }
}
