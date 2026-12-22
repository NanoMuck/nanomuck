/**
 * Lanes of the analog plot (AXS-01, AXS-02; docs/WAVEFORM_V2.md 3.2): explicit objects `{id, unit, traces, scale, range,
 * lock, logic}`, one per unit by default (order V, A, dB, deg, other), edited through the legend menu: `Move to new lane`,
 * `Move to lane N`, `One lane per trace` and `Remove lane`. Every function is pure: it returns a new list, or the same list
 * when nothing changed, so a reducer can commit it to the edit history and a no-op costs nothing.
 *
 * A lane lists ALL the traces assigned to it, shown or hidden; hiding a trace (`hidden` of the view) does not move it. A lane
 * with no shown trace is not drawn and takes no height.
 */
import type { ViewLane } from "../../model/types";

/** AXS-01: at most this many traces are on when a file opens. */
export const MAX_DEFAULT_TRACES = 8;
/** AXS-01: more traces than this adds a filter field to the legend. */
export const FILTER_AFTER = 12;
/** AXS-02: a lane is at least this high (CSS px). */
export const MIN_LANE_PX = 96;

export interface TraceUnit {
  name: string;
  unit: string;
}

/** The order of the default lanes: V, A, dB, deg, everything else. */
export function unitClass(unit: string): 0 | 1 | 2 | 3 | 4 {
  if (unit === "V") return 0;
  if (unit === "A") return 1;
  if (unit.startsWith("dB")) return 2;
  if (unit === "deg" || unit === "°") return 3;
  return 4;
}

/**
 * The traces that are on when a file opens (AXS-01). A file with at most 8 traces shows all of them; a larger one (the
 * 33-column corner file) shows the first 8 whose name has no `.` (no hierarchy), in file order; when every name has a dot the
 * first 8 in file order. The others are listed, off.
 */
export function defaultTraces(names: readonly string[]): { shown: string[]; hidden: string[] } {
  if (names.length <= MAX_DEFAULT_TRACES) return { shown: [...names], hidden: [] };
  const plain = names.filter((name) => !name.includes("."));
  const shown = (plain.length > 0 ? plain : names).slice(0, MAX_DEFAULT_TRACES);
  const on = new Set(shown);
  return { shown, hidden: names.filter((name) => !on.has(name)) };
}

/** `lane-1`, `lane-2` ...: the next id that no lane of the list has. */
export function newLaneId(lanes: readonly ViewLane[]): string {
  let n = 0;
  for (const lane of lanes) {
    const match = /^lane-(\d+)$/.exec(lane.id);
    if (match) n = Math.max(n, Number(match[1]));
  }
  return `lane-${n + 1}`;
}

function makeLane(id: string, unit: string, traces: string[]): ViewLane {
  return { id, unit, traces, scale: "lin", range: null, lock: false, logic: false };
}

/** One lane per distinct unit, ordered V, A, dB, deg, other and by first appearance inside a class. */
export function defaultLanes(traces: readonly TraceUnit[]): ViewLane[] {
  const units: string[] = [];
  for (const trace of traces) if (!units.includes(trace.unit)) units.push(trace.unit);
  units.sort((a, b) => unitClass(a) - unitClass(b));
  const lanes: ViewLane[] = [];
  for (const unit of units) lanes.push(makeLane(`lane-${lanes.length + 1}`, unit, traces.filter((t) => t.unit === unit).map((t) => t.name)));
  return lanes;
}

export function laneOf(lanes: readonly ViewLane[], trace: string): ViewLane | undefined {
  return lanes.find((lane) => lane.traces.includes(trace));
}

function without(lanes: readonly ViewLane[], trace: string): ViewLane[] {
  return lanes.map((lane) => (lane.traces.includes(trace) ? { ...lane, traces: lane.traces.filter((t) => t !== trace) } : lane));
}

/** Drops the lanes that have no trace left (a lane the user emptied by moving the last trace away). */
function pruned(lanes: readonly ViewLane[]): ViewLane[] {
  return lanes.filter((lane) => lane.traces.length > 0);
}

const unitOfTrace = (traces: readonly TraceUnit[], name: string): string => traces.find((t) => t.name === name)?.unit ?? "";

/** `Move to new lane`: the trace gets a lane of its own, right after the lane it left. */
export function moveToNewLane(lanes: readonly ViewLane[], traces: readonly TraceUnit[], name: string): ViewLane[] {
  const from = laneOf(lanes, name);
  if (from && from.traces.length === 1) return lanes as ViewLane[];
  const at = from ? lanes.indexOf(from) + 1 : lanes.length;
  const next = without(lanes, name);
  next.splice(at, 0, makeLane(newLaneId(lanes), unitOfTrace(traces, name), [name]));
  return pruned(next);
}

/** `Move to lane N`: into an existing lane (a no-op into the lane it is already in). */
export function moveToLane(lanes: readonly ViewLane[], name: string, laneId: string): ViewLane[] {
  const target = lanes.find((lane) => lane.id === laneId);
  const from = laneOf(lanes, name);
  if (!target || target === from) return lanes as ViewLane[];
  return pruned(without(lanes, name).map((lane) => (lane.id === laneId ? { ...lane, traces: [...lane.traces, name] } : lane)));
}

/** `One lane per trace`: every trace gets its own lane, in the order V, A, dB, deg, other and file order inside a class. */
export function onePerTrace(lanes: readonly ViewLane[], traces: readonly TraceUnit[]): ViewLane[] {
  if (lanes.length > 0 && lanes.every((lane) => lane.traces.length <= 1) && traces.every((t) => laneOf(lanes, t.name))) return lanes as ViewLane[];
  const order = traces.map((trace, index) => ({ trace, index })).sort((a, b) => unitClass(a.trace.unit) - unitClass(b.trace.unit) || a.index - b.index);
  // Fresh ids by position; a trace keeps the scale, range, lock and |y| of the lane it came from.
  return order.map(({ trace }, i) => {
    const old = laneOf(lanes, trace.name);
    const lane = makeLane(`lane-${i + 1}`, old?.unit ?? trace.unit, [trace.name]);
    if (!old) return lane;
    const kept: ViewLane = { ...lane, scale: old.scale, range: old.range, lock: old.lock, logic: old.logic };
    return old.abs ? { ...kept, abs: true } : kept;
  });
}

/** `Remove lane`: the lane goes and its traces are returned so the caller hides them (they stay listed, off). */
export function removeLane(lanes: readonly ViewLane[], laneId: string): { lanes: ViewLane[]; removed: string[] } {
  const lane = lanes.find((l) => l.id === laneId);
  if (!lane) return { lanes: lanes as ViewLane[], removed: [] };
  return { lanes: lanes.filter((l) => l !== lane), removed: [...lane.traces] };
}

/** A trace that is shown needs a lane: the one of its unit, or a new one placed by the class order. */
export function assignLane(lanes: readonly ViewLane[], traces: readonly TraceUnit[], name: string): ViewLane[] {
  if (laneOf(lanes, name)) return lanes as ViewLane[];
  const unit = unitOfTrace(traces, name);
  const same = lanes.find((lane) => lane.unit === unit && lane.scale !== "db");
  if (same) return lanes.map((lane) => (lane === same ? { ...lane, traces: [...lane.traces, name] } : lane));
  const rank = unitClass(unit);
  let at = lanes.length;
  for (let i = 0; i < lanes.length; i++) if (unitClass(lanes[i]!.unit) > rank) { at = i; break; }
  const next = lanes.slice();
  next.splice(at, 0, makeLane(newLaneId(lanes), unit, [name]));
  return next;
}

/** The lanes that have at least one shown trace, in order (the ones that are drawn). */
export function visibleLanes(lanes: readonly ViewLane[], hidden: ReadonlySet<string>): ViewLane[] {
  return lanes.filter((lane) => lane.traces.some((trace) => !hidden.has(trace)));
}

/** The lane layout (AXS-02): equal split of the height, at least `MIN_LANE_PX` each; more lanes than fit scroll. */
export interface LaneLayout {
  laneHeight: number;
  /** The height of all lanes together. */
  content: number;
  maxScroll: number;
}

export function layoutLanes(count: number, availableHeight: number): LaneLayout {
  const n = Math.max(1, count);
  const laneHeight = Math.max(MIN_LANE_PX, Math.floor(Math.max(0, availableHeight) / n));
  const content = laneHeight * count;
  return { laneHeight, content, maxScroll: Math.max(0, content - Math.max(0, availableHeight)) };
}

/** The 1-based number of a lane among the lanes that are drawn: `Lane 2`. */
export function laneNumber(lanes: readonly ViewLane[], hidden: ReadonlySet<string>, laneId: string): number {
  return visibleLanes(lanes, hidden).findIndex((lane) => lane.id === laneId) + 1;
}
