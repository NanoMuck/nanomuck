/**
 * The analog slot of the state (frozen by W3b-1, owned by W5a and W5b from then on). The common slice counts time in
 * timescale ticks, so the analog plot keeps its own view here, in x units (AXS-07): lanes, hidden traces and the x scale are
 * view edits with their own 50-step undo history (SIG-15), the x window and the y ranges the user zoomed are the zoom history
 * (Backspace, 50 views), and the cursors, the selected trace and the pointer mode are plain state. `ext/analog.*` actions are
 * the only way in; `history/undo` and `history/redo` of the core set step the edit history here too.
 */
import type { TraceRole, ViewLane } from "../../model/types";
import type { Scale } from "../../query/analog";
import { assignLane, defaultLanes, defaultTraces, laneOf, moveToLane, moveToNewLane, newLaneId, onePerTrace, removeLane, type TraceUnit } from "../../ui/analog/lanes";
import { clampView, cursorsView, edgeView, fitView, panFraction, panPixels, regionView, rescaleView, revealView, zoomAt, type TimeRange, type XAxis } from "../../ui/analog/viewport";
import type { WaveAction } from "../actions";
import { commit, createHistory, redo, undo, type History } from "../history";
import type { CommonState } from "./common";

/** A drag on the plot pans (`pan`) or draws a zoom box (`region`, the Zoom mode of AXS-07). */
export type AnalogMode = "pan" | "region";
export type CursorName = "a" | "b";

export interface AnalogTraceInfo extends TraceUnit {
  role: TraceRole;
}

/** What undo and redo step through. */
export interface AnalogEdits {
  /** The explicit lane objects (AXS-02); `range` is set only while the range is typed or locked (AXS-06). */
  lanes: ViewLane[];
  hidden: string[];
  xScale: Scale;
}

/** One zoom step: the x window, and the y ranges the user zoomed (by lane id, in the lane's display domain). */
export interface AnalogViewStep {
  x: TimeRange;
  y: Readonly<Record<string, readonly [number, number]>>;
}

export interface AnalogSliceState {
  /** Empty until a model arrived. */
  traces: AnalogTraceInfo[];
  axis: XAxis;
  /** The x column's header name and unit (`time`, `s`). */
  xName: string;
  xUnit: string;
  edits: History<AnalogEdits>;
  zoom: History<AnalogViewStep>;
  cursors: { a: number | null; b: number | null; active: CursorName };
  /** The selected trace (the lane menu, the slope, the arrow keys). */
  selected: string | null;
  /** The trace was selected by opening the file and not by a person: Esc is not used up by it. */
  given?: boolean;
  /** The trace to select when nobody has chosen one (`select` of `ready`): a view that is restored needs it again. */
  first?: string;
  /** The focused lane: Shift+L, D and the axis commands act on it. */
  focus: string | null;
  mode: AnalogMode;
  /** Scroll offset of the lanes in CSS px. */
  scroll: number;
}

const NO_AXIS: XAxis = { bounds: { start: 0, end: 1 }, minSpan: 1e-12, positive: 0 };

export function initialAnalog(): AnalogSliceState {
  return {
    traces: [], axis: NO_AXIS, xName: "", xUnit: "", edits: createHistory<AnalogEdits>({ lanes: [], hidden: [], xScale: "lin" }),
    zoom: createHistory<AnalogViewStep>({ x: { from: 0, to: 1 }, y: {} }), cursors: { a: null, b: null, active: "a" }, selected: null,
    focus: null, mode: "pan", scroll: 0,
  };
}

export interface AnalogReady {
  traces: AnalogTraceInfo[];
  axis: XAxis;
  xName: string;
  xUnit: string;
  /** Keep the lanes, hidden traces, view and cursors that still fit (a reload of the same result, L6). */
  keep?: boolean;
  /** What a magnitude in dB is counted from (`dbUnit` of the model); "dB" when it is not known. */
  dbUnit?: string;
  /** The trace that is chosen at the start, when it is shown; else the first one. */
  select?: string;
}

export interface LaneRangeChange { laneId: string; range: readonly [number, number] }

/** A saved view (PER-01): the edits, the x window and the cursors, replacing what is shown. */
export interface AnalogRestore extends AnalogEdits {
  /** Null: the whole sweep. */
  x: TimeRange | null;
  cursors: AnalogSliceState["cursors"];
}

const act = (name: string, payload?: unknown): WaveAction => ({ type: `ext/analog.${name}`, ...(payload === undefined ? {} : { payload }) });

export const analogActions = {
  ready: (payload: AnalogReady) => act("ready", payload),
  view: (x: TimeRange, record = true) => act("view", { x, record }),
  zoom: (factor: number, fraction?: number, record = true) => act("zoom", { factor, fraction, record }),
  panPx: (dxPx: number, widthPx: number, record = false) => act("pan", { dxPx, widthPx, record }),
  panFraction: (fraction: number) => act("pan", { fraction, record: true }),
  edge: (edge: "start" | "end") => act("edge", edge),
  fit: () => act("fit"),
  /** A box zoom: x from x0 to x1 and, when given, the y range of one lane (display domain). */
  region: (x0: number, x1: number, lane?: LaneRangeChange) => act("region", { x0, x1, lane }),
  zoomCursors: () => act("zoomCursors"),
  back: () => act("back"),
  forward: () => act("forward"),
  /** Remembers the current view as one history step before a continuous gesture (a drag or a wheel burst) replaces it. */
  mark: () => act("mark"),
  zoomY: (laneId: string, range: readonly [number, number], record = true) => act("zoomY", { laneId, range, record }),
  autoscale: (fit = false) => act("autoscale", { fit }),
  cursor: (which: CursorName, x: number | null, reveal = false) => act("cursor", { which, x, reveal }),
  /** C: adds the second cursor, or swaps the active one. */
  second: () => act("second"),
  select: (trace: string | null) => act("select", trace),
  focus: (laneId: string) => act("focus", laneId),
  toggle: (trace: string, on?: boolean) => act("toggle", { trace, on }),
  showAll: () => act("showAll"),
  logX: (on?: boolean) => act("logX", on),
  laneScale: (laneId: string, scale: ViewLane["scale"]) => act("laneScale", { laneId, scale }),
  /** A typed range in the units the user reads, locked or not; null goes back to autoscale. */
  laneRange: (laneId: string, range: [number, number] | null, lock: boolean) => act("laneRange", { laneId, range, lock }),
  plotAbs: (laneId: string, on?: boolean) => act("plotAbs", { laneId, on }),
  newLane: (trace: string) => act("newLane", trace),
  toLane: (trace: string, laneId: string) => act("toLane", { trace, laneId }),
  onePerTrace: () => act("onePerTrace"),
  removeLane: (laneId: string) => act("removeLane", laneId),
  logic: (trace: string, on: boolean) => act("logic", { trace, on }),
  bode: (dbUnit: string) => act("bode", dbUnit),
  mode: (mode?: AnalogMode) => act("mode", mode),
  scroll: (top: number) => act("scroll", top),
  restore: (payload: AnalogRestore) => act("restore", payload),
};

// ---------------------------------------------------------------------------------------------------------------------
// Selectors

export const analogView = (s: AnalogSliceState): TimeRange => s.zoom.present.x;

/** The shown traces in file order. */
export function shownTraces(s: AnalogSliceState): AnalogTraceInfo[] {
  const hidden = new Set(s.edits.present.hidden);
  return s.traces.filter((trace) => !hidden.has(trace.name));
}

/** The lane of the focus (Shift+L, D, A): the focused one, else the selected trace's, else the first with a shown trace. */
export function focusedLane(s: AnalogSliceState): ViewLane | undefined {
  const { lanes, hidden } = s.edits.present;
  const off = new Set(hidden);
  const shown = (lane: ViewLane) => lane.traces.some((t) => !off.has(t));
  const byFocus = lanes.find((lane) => lane.id === s.focus && shown(lane));
  if (byFocus) return byFocus;
  const bySelection = s.selected ? laneOf(lanes, s.selected) : undefined;
  return bySelection && shown(bySelection) ? bySelection : lanes.find(shown);
}

// ---------------------------------------------------------------------------------------------------------------------
// Reducer

const edit = (s: AnalogSliceState, change: Partial<AnalogEdits>): AnalogSliceState => ({ ...s, edits: commit(s.edits, { ...s.edits.present, ...change }) });

const lanesEdit = (s: AnalogSliceState, lanes: ViewLane[], hidden = s.edits.present.hidden): AnalogSliceState =>
  lanes === s.edits.present.lanes && hidden === s.edits.present.hidden ? s : edit(s, { lanes, hidden });

const sameStep = (a: AnalogViewStep, b: AnalogViewStep): boolean => a.x.from === b.x.from && a.x.to === b.x.to && a.y === b.y;

function withStep(s: AnalogSliceState, step: AnalogViewStep, record: boolean): AnalogSliceState {
  if (sameStep(step, s.zoom.present)) return s;
  return { ...s, zoom: record ? commit(s.zoom, step) : { past: s.zoom.past, present: step, future: [] } };
}

const withX = (s: AnalogSliceState, x: TimeRange, record: boolean): AnalogSliceState => withStep(s, { ...s.zoom.present, x }, record);

/** The zoomed y ranges without the named lanes (their domain changed), or none at all. */
function dropY(s: AnalogSliceState, laneIds: readonly string[] | null): AnalogSliceState {
  const y = s.zoom.present.y;
  const keys = Object.keys(y);
  if (keys.length === 0 || (laneIds !== null && !laneIds.some((id) => id in y))) return s;
  const next: Record<string, readonly [number, number]> = {};
  if (laneIds !== null) for (const key of keys) if (!laneIds.includes(key)) next[key] = y[key]!;
  return withStep(s, { x: s.zoom.present.x, y: next }, false);
}

function lanePatch(s: AnalogSliceState, laneId: string, patch: (lane: ViewLane) => ViewLane): ViewLane[] {
  const lanes = s.edits.present.lanes;
  let changed = false;
  const next = lanes.map((lane) => {
    if (lane.id !== laneId) return lane;
    const patched = patch(lane);
    if (patched !== lane) changed = true;
    return patched;
  });
  return changed ? next : lanes;
}

function ready(s: AnalogSliceState, p: AnalogReady): AnalogSliceState {
  const names = p.traces.map((t) => t.name);
  const base = { traces: p.traces, axis: p.axis, xName: p.xName, xUnit: p.xUnit };
  if (p.keep && s.traces.length > 0 && s.xName === p.xName) {
    const present = new Set(names);
    const old = new Set(s.traces.map((t) => t.name));
    const lanes = s.edits.present.lanes.map((lane) => ({ ...lane, traces: lane.traces.filter((t) => present.has(t)) })).filter((lane) => lane.traces.length > 0);
    const added = names.filter((name) => !old.has(name));
    const grown = added.reduce<ViewLane[]>((list, name) => assignLane(list, p.traces, name), lanes);
    const hidden = s.edits.present.hidden.filter((name) => present.has(name));
    const x = clampView(s.zoom.present.x, p.axis, s.edits.present.xScale);
    return { ...s, ...base, edits: createHistory({ ...s.edits.present, lanes: grown, hidden }), zoom: createHistory({ x, y: s.zoom.present.y }), selected: s.selected && present.has(s.selected) ? s.selected : null };
  }
  const { shown, hidden } = defaultTraces(names);
  const wanted = p.select ?? s.first;
  const first = wanted !== undefined && shown.includes(wanted) ? wanted : shown[0] ?? null;
  const x = fitView(p.axis, "lin");
  const middle = (p.axis.bounds.start + p.axis.bounds.end) / 2;
  const plain: AnalogSliceState = {
    ...initialAnalog(), ...base, mode: s.mode, edits: createHistory<AnalogEdits>({ lanes: defaultLanes(p.traces), hidden, xScale: "lin" }),
    zoom: createHistory<AnalogViewStep>({ x, y: {} }), cursors: { a: middle, b: null, active: "a" }, selected: first, given: true,
    ...(wanted === undefined ? {} : { first: wanted }),
  };
  if (p.xUnit !== "Hz" || !(p.axis.positive > 0)) return plain;
  // A frequency response starts as one reads it: decades on x, dB and degrees. On a linear axis the corner of a filter is squeezed at the left edge.
  const view = bode(plain, p.dbUnit ?? "dB");
  if (view === plain) return plain;
  const { from, to } = view.zoom.present.x;
  return { ...view, edits: createHistory(view.edits.present), zoom: createHistory(view.zoom.present), cursors: { a: Math.sqrt(from * to), b: null, active: "a" } };
}

/** The Bode preset (AXS-05): a dB lane with the `mag(` traces and a degree lane with the phases on a log frequency axis. */
function bode(s: AnalogSliceState, dbUnit: string): AnalogSliceState {
  const mags = s.traces.filter((t) => t.role === "mag" || t.role === "db").map((t) => t.name);
  const phases = s.traces.filter((t) => t.role === "phase").map((t) => t.name);
  if (mags.length === 0 && phases.length === 0) return s;
  const taken = new Set([...mags, ...phases]);
  const rest = s.edits.present.lanes.map((lane) => ({ ...lane, traces: lane.traces.filter((t) => !taken.has(t)) })).filter((lane) => lane.traces.length > 0);
  const lanes: ViewLane[] = [];
  const add = (unit: string, scale: ViewLane["scale"], traces: string[]) => {
    if (traces.length > 0) lanes.push({ id: newLaneId([...rest, ...lanes]), unit, traces, scale, range: null, lock: false, logic: false });
  };
  add(dbUnit, "db", mags);
  add("deg", "lin", phases);
  const xScale: Scale = s.axis.positive > 0 ? "log" : s.edits.present.xScale;
  return withStep(edit(s, { lanes: [...lanes, ...rest], xScale }), { x: fitView(s.axis, xScale), y: {} }, true);
}

export function reduceAnalog(state: AnalogSliceState, action: WaveAction, _common: CommonState): AnalogSliceState {
  if (action.type === "history/undo" || action.type === "history/redo") {
    const edits = action.type === "history/undo" ? undo(state.edits) : redo(state.edits);
    if (!edits) return state;
    const next = { ...state, edits };
    return edits.present.xScale === state.edits.present.xScale ? next : withX(next, rescaleView(next.zoom.present.x, next.axis, edits.present.xScale), false);
  }
  if (!action.type.startsWith("ext/analog.")) return state;
  const name = action.type.slice("ext/analog.".length);
  const payload = (action as { payload?: unknown }).payload;
  if (name === "ready") return ready(state, payload as AnalogReady);
  if (name === "mode") {
    const mode = (payload as AnalogMode | undefined) ?? (state.mode === "pan" ? "region" : "pan");
    return mode === state.mode ? state : { ...state, mode };
  }
  if (state.traces.length === 0) return state;
  const { axis } = state;
  const { lanes, hidden, xScale } = state.edits.present;
  const x = state.zoom.present.x;
  switch (name) {
    case "view": {
      const p = payload as { x: TimeRange; record: boolean };
      return withX(state, clampView(p.x, axis, xScale), p.record);
    }
    case "zoom": {
      const p = payload as { factor: number; fraction?: number; record: boolean };
      return withX(state, zoomAt(x, p.factor, p.fraction ?? zoomAnchor(state), axis, xScale), p.record);
    }
    case "pan": {
      const p = payload as { dxPx?: number; widthPx?: number; fraction?: number; record: boolean };
      const next = p.fraction !== undefined ? panFraction(x, p.fraction, axis, xScale) : panPixels(x, p.dxPx!, p.widthPx!, axis, xScale);
      return withX(state, next, p.record);
    }
    case "edge": return withX(state, edgeView(x, payload as "start" | "end", axis, xScale), true);
    case "fit": return withX(state, fitView(axis, xScale), true);
    case "region": {
      const p = payload as { x0: number; x1: number; lane?: LaneRangeChange };
      const y = p.lane ? { ...state.zoom.present.y, [p.lane.laneId]: p.lane.range } : state.zoom.present.y;
      return withStep(state, { x: regionView(p.x0, p.x1, axis, xScale), y }, true);
    }
    case "zoomCursors": return withX(state, cursorsView(x, state.cursors.a, state.cursors.b, axis, xScale), true);
    case "back": { const zoom = undo(state.zoom); return zoom ? { ...state, zoom } : state; }
    case "forward": { const zoom = redo(state.zoom); return zoom ? { ...state, zoom } : state; }
    case "mark": return { ...state, zoom: commit(state.zoom, { ...state.zoom.present }) };
    case "zoomY": {
      const p = payload as { laneId: string; range: readonly [number, number]; record: boolean };
      if (!(p.range[1] > p.range[0]) || !Number.isFinite(p.range[0]) || !Number.isFinite(p.range[1])) return state;
      return withStep({ ...state, focus: p.laneId }, { x, y: { ...state.zoom.present.y, [p.laneId]: p.range } }, p.record);
    }
    case "autoscale": {
      const y = Object.keys(state.zoom.present.y).length === 0 ? state.zoom.present.y : {};
      return withStep(state, { x: (payload as { fit: boolean }).fit ? fitView(axis, xScale) : x, y }, true);
    }
    case "cursor": {
      const p = payload as { which: CursorName; x: number | null; reveal: boolean };
      const { bounds } = axis;
      const value = p.x === null ? null : Math.min(bounds.end, Math.max(bounds.start, p.x));
      const active: CursorName = value === null ? "a" : p.which;
      const same = state.cursors[p.which] === value && state.cursors.active === active;
      const next = same ? state : { ...state, cursors: { ...state.cursors, [p.which]: value, active } };
      return p.reveal && value !== null ? withX(next, revealView(next.zoom.present.x, value, axis, xScale), false) : next;
    }
    case "second": {
      const { a, b, active } = state.cursors;
      if (b !== null) return { ...state, cursors: { a, b, active: active === "a" ? "b" : "a" } };
      const at = a ?? (x.from + x.to) / 2;
      // A tenth of the window to the right (left at the end of the trace), measured in the displayed coordinates.
      const span = xScale === "log" ? at * (Math.pow(x.to / x.from, 0.1) - 1) : 0.1 * (x.to - x.from);
      const right = Math.min(axis.bounds.end, at + span);
      return { ...state, cursors: { a: at, b: right === at ? Math.max(axis.bounds.start, at - span) : right, active: "b" } };
    }
    case "select": {
      const trace = payload as string | null;
      const focus = trace ? laneOf(lanes, trace)?.id ?? state.focus : state.focus;
      return trace === state.selected && focus === state.focus && !state.given ? state : { ...state, selected: trace, focus, given: false };
    }
    case "focus": return payload === state.focus ? state : { ...state, focus: payload as string };
    case "toggle": {
      const p = payload as { trace: string; on?: boolean };
      const off = hidden.includes(p.trace);
      const on = p.on ?? off;
      if (on !== off) return state;
      if (!on) return edit(state, { hidden: [...hidden, p.trace] });
      return edit(state, { lanes: assignLane(lanes, state.traces, p.trace), hidden: hidden.filter((t) => t !== p.trace) });
    }
    case "showAll": {
      if (hidden.length === 0) return state;
      const grown = hidden.reduce<ViewLane[]>((list, trace) => assignLane(list, state.traces, trace), lanes);
      return edit(state, { lanes: grown, hidden: [] });
    }
    case "logX": {
      const on = (payload as boolean | undefined) ?? xScale !== "log";
      const scale: Scale = on ? "log" : "lin";
      if (scale === xScale || (on && !(axis.positive > 0))) return state;
      return withX(edit(state, { xScale: scale }), rescaleView(x, axis, scale), true);
    }
    case "laneScale": {
      const p = payload as { laneId: string; scale: ViewLane["scale"] };
      const next = lanePatch(state, p.laneId, (lane) => {
        if (lane.scale === p.scale) return lane;
        const keep = lane.range !== null && p.scale !== "db" && lane.scale !== "db" && (p.scale === "lin" || (lane.range[0] > 0 && lane.range[1] > 0));
        return { ...lane, scale: p.scale, range: keep ? lane.range : null, lock: keep && lane.lock };
      });
      return next === lanes ? state : dropY(lanesEdit(state, next), [p.laneId]);
    }
    case "laneRange": {
      const p = payload as { laneId: string; range: [number, number] | null; lock: boolean };
      if (p.range && !(p.range[1] > p.range[0])) return state;
      const next = lanePatch(state, p.laneId, (lane) => ({ ...lane, range: p.range, lock: p.range !== null && p.lock }));
      return next === lanes ? state : dropY(lanesEdit(state, next), [p.laneId]);
    }
    case "plotAbs": {
      const p = payload as { laneId: string; on?: boolean };
      const next = lanePatch(state, p.laneId, (lane) => {
        const on = p.on ?? lane.abs !== true;
        if (on === (lane.abs === true)) return lane;
        const { abs: _abs, ...rest } = lane;
        return on ? { ...rest, abs: true } : rest;
      });
      return next === lanes ? state : dropY(lanesEdit(state, next), [p.laneId]);
    }
    case "newLane": return lanesEdit(state, moveToNewLane(lanes, state.traces, payload as string));
    case "toLane": {
      const p = payload as { trace: string; laneId: string };
      return lanesEdit(state, moveToLane(lanes, p.trace, p.laneId));
    }
    case "onePerTrace": {
      const next = onePerTrace(lanes, state.traces);
      return next === lanes ? state : dropY(lanesEdit(state, next), null);
    }
    case "removeLane": {
      const result = removeLane(lanes, payload as string);
      if (result.lanes === lanes) return state;
      const selected = state.selected && result.removed.includes(state.selected) ? null : state.selected;
      const off = [...hidden, ...result.removed.filter((t) => !hidden.includes(t))];
      return { ...lanesEdit(state, result.lanes, off), selected };
    }
    case "logic": {
      const p = payload as { trace: string; on: boolean };
      const from = laneOf(lanes, p.trace);
      if (!from || from.logic === p.on) return state;
      const rest = lanes.map((lane) => (lane === from ? { ...lane, traces: lane.traces.filter((t) => t !== p.trace) } : lane)).filter((lane) => lane.traces.length > 0);
      if (!p.on) return lanesEdit(state, assignLane(rest, state.traces, p.trace));
      const logic = rest.find((lane) => lane.logic);
      const next: ViewLane[] = logic
        ? rest.map((lane) => (lane === logic ? { ...lane, traces: [...lane.traces, p.trace] } : lane))
        : [...rest, { id: newLaneId(lanes), unit: "logic", traces: [p.trace], scale: "lin", range: null, lock: false, logic: true }];
      return lanesEdit(state, next);
    }
    case "bode": return bode(state, payload as string);
    case "restore": return restore(state, payload as AnalogRestore);
    case "scroll": {
      const top = Math.max(0, Math.round(payload as number));
      return top === state.scroll ? state : { ...state, scroll: top };
    }
    default: return state;
  }
}

/**
 * A saved view applied to the traces of this result: lanes and hidden traces that no longer exist are dropped, a trace the
 * view does not mention stays off (new signals are not added by themselves, PER-02), the window and the cursors are held
 * inside the sweep, and the undo history starts here.
 */
function restore(s: AnalogSliceState, p: AnalogRestore): AnalogSliceState {
  const present = new Set(s.traces.map((t) => t.name));
  const lanes = p.lanes.map((lane) => ({ ...lane, traces: lane.traces.filter((t) => present.has(t)) })).filter((lane) => lane.traces.length > 0);
  if (lanes.length === 0) return s;
  const off = p.hidden.filter((name) => present.has(name));
  const placed = new Set([...lanes.flatMap((lane) => lane.traces), ...off]);
  const hidden = [...off, ...s.traces.map((t) => t.name).filter((name) => !placed.has(name))];
  const xScale: Scale = p.xScale === "log" && s.axis.positive > 0 ? "log" : "lin";
  const held = p.x ? clampView(p.x, s.axis, xScale) : fitView(s.axis, xScale);
  // A window that fits is kept to the last bit, so reopening a saved view leaves nothing to save.
  const same = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.abs(held.to - held.from);
  const x = p.x && same(held.from, p.x.from) && same(held.to, p.x.to) ? p.x : held;
  const inside = (at: number | null): number | null => (at === null ? null : Math.min(s.axis.bounds.end, Math.max(s.axis.bounds.start, at)));
  const b = inside(p.cursors.b);
  const cursors = { a: inside(p.cursors.a), b, active: b === null ? "a" : p.cursors.active };
  const shown = lanes.flatMap((lane) => lane.traces).filter((name) => !hidden.includes(name));
  return {
    ...s, cursors, edits: createHistory<AnalogEdits>({ lanes, hidden, xScale }), zoom: createHistory<AnalogViewStep>({ x, y: {} }),
    selected: s.first !== undefined && shown.includes(s.first) ? s.first : shown[0] ?? null, given: true, focus: null, scroll: 0,
  };
}

/** Zoom keys and buttons zoom about the active cursor when it is visible, else about the centre (NAV-01). */
function zoomAnchor(state: AnalogSliceState): number {
  const { x } = state.zoom.present;
  const at = state.cursors[state.cursors.active] ?? state.cursors.a;
  if (at === null) return 0.5;
  const log = state.edits.present.xScale === "log";
  const f = log ? (Math.log10(at) - Math.log10(x.from)) / (Math.log10(x.to) - Math.log10(x.from)) : (at - x.from) / (x.to - x.from);
  return f >= 0 && f <= 1 ? f : 0.5;
}
