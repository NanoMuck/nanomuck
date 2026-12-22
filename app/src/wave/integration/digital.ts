/**
 * What the digital document saves, restores and focuses (docs/WAVEFORM_V2.md PER-01, PER-02, INT-02): pure functions of
 * the model and the state. A row the data no longer has keeps its key and shows as a ghost row.
 */
import type { DigitalModel, ViewRow, ViewSignalRow, WaveFocusRequest, WaveTime, WaveViewState } from "../model/types";
import { declCount, keyAt, pathAt } from "../model/packed";
import { secondsPerTick, hasRealUnit } from "../model/time";
import { changeAt } from "../query/digital";
import type { DataIdentity } from "../state/persist";
import { otherPath, viewFingerprint } from "../state/persist";
import { flatRows, rowKeyOf, toViewState, type DeclIndex, type RowView } from "../state/selectors";
import type { WaveState } from "../state/store";
import type { Cursors, Marker } from "../view/markers";
import type { TimeRange } from "../view/viewport";
import { clockView } from "../ui/digital/readout";
import { S, fill } from "../ui/strings";

export const timescaleText = (model: Pick<DigitalModel, "timescale">): string => `${model.timescale.count}${model.timescale.unit}`;

/** The signal paths of the data, for the match and the fingerprint. */
export function digitalIdentity(model: Pick<DigitalModel, "header" | "timescale">): DataIdentity & { fingerprint: string } {
  const names = new Set<string>();
  const count = declCount(model.header);
  for (let decl = 0; decl < count; decl++) names.add(pathAt(model.header, decl));
  return { kind: "digital", timescale: timescaleText(model), names, fingerprint: viewFingerprint(names, "time", timescaleText(model)) };
}

export function digitalSnapshot(state: WaveState, key: string, identity: { timescale: string; fingerprint: string }, subset?: readonly string[] | null): WaveViewState {
  const view = toViewState(state, { key, timescale: identity.timescale, fingerprint: identity.fingerprint });
  return subset && subset.length > 0 ? { ...view, subset: [...subset] } : view;
}

/**
 * Gives each saved signal row the key the data uses (`TOP.tb.count` is stored by path; the row key adds the range). A path
 * that the data lacks is tried with the outer `TOP` taken away or added; the row keeps the path that was saved.
 */
export function resolveRows(rows: readonly ViewRow[], model: Pick<DigitalModel, "header">, index: DeclIndex): ViewRow[] {
  let byPath: Map<string, number> | null = null;
  const findPath = (path: string): number => {
    if (!byPath) {
      byPath = new Map();
      for (let decl = declCount(model.header) - 1; decl >= 0; decl--) byPath.set(pathAt(model.header, decl), decl);
    }
    return byPath.get(path) ?? -1;
  };
  const find = (row: ViewSignalRow, path: string): number => { const decl = index.resolve(rowKeyOf(row)); return decl >= 0 ? decl : findPath(path); };
  const signals = (list: readonly ViewRow[]): ViewSignalRow[] => list.flatMap((row) => (row.type === "group" ? signals(row.rows) : row.type === "signal" ? [row] : []));
  const shown = new Set(signals(rows).map((row) => find(row, row.path)));
  const walk = (list: readonly ViewRow[]): ViewRow[] => list.map((row) => {
    if (row.type === "group") return { ...row, rows: walk(row.rows) };
    if (row.type !== "signal" || index.resolve(rowKeyOf(row)) >= 0) return row;
    let decl = findPath(row.path);
    if (decl < 0) {
      decl = findPath(otherPath(row.path));
      if (decl < 0 || shown.has(decl)) return row;
      shown.add(decl);
    }
    const key = keyAt(model.header, decl);
    return key === row.path && row.key === undefined ? row : { ...row, key };
  });
  return walk(rows);
}

export interface RestoredView {
  rows: ViewRow[];
  /** Null: fit the whole trace. */
  range: TimeRange | null;
  cursors: Cursors;
  markers: Marker[];
  layout: { nameWidth: number; valueWidth: number };
  /** Paths of rows the data does not have. */
  missing: string[];
}

export function restoreDigital(view: WaveViewState, model: Pick<DigitalModel, "header">, index: DeclIndex): RestoredView {
  const rows = resolveRows(view.rows, model, index);
  const from = Number(view.viewport.from), to = Number(view.viewport.to);
  const time = (text: string | null): number | null => (text === null ? null : Math.round(Number(text)));
  const missing = flatRows(rows).flatMap((entry) => (entry.row.type === "signal" && entry.row.bitOf === undefined && index.resolve(entry.key) < 0 ? [entry.row.path] : []));
  return {
    rows, missing, range: to > from ? { from, to } : null,
    cursors: { a: time(view.cursors.a), b: time(view.cursors.b), active: view.cursors.active, snap: view.cursors.snap },
    markers: view.markers.map((marker) => ({ name: marker.name, time: Math.round(Number(marker.time)) })),
    layout: view.layout,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Focus request (INT-02)

const EXPONENT: Readonly<Record<string, number>> = { s: 0, ms: -3, us: -6, ns: -9, ps: -12, fs: -15 };

/** A requested time in ticks; null when it cannot be said (a unit against a trace without one, or not a number). */
export function ticksOf(time: WaveTime | "end", model: Pick<DigitalModel, "timescale" | "endTime">): number | null {
  if (time === "end" || time.value === "end") return model.endTime;
  const value = Number(time.value);
  if (!/^\s*\d+(\.\d+)?([eE][+-]?\d+)?\s*$/.test(time.value) || !Number.isFinite(value)) return null;
  if (!time.unit || time.unit === "ticks") return value;
  if (!hasRealUnit(model.timescale)) return null;
  const ticks = (value * Math.pow(10, EXPONENT[time.unit]!)) / secondsPerTick(model.timescale);
  return Number(ticks.toPrecision(15));
}

const grouped = (text: string): string => text.replace(/^(\d+)/, (whole) => whole.replace(/\B(?=(\d{3})+(?!\d))/g, ","));

/** `1,230 ns`: the time as the request gave it, else in the timescale's unit. */
export function focusTimeText(request: WaveFocusRequest, ticks: number, model: Pick<DigitalModel, "timescale">): string {
  const time = request.time;
  if (time !== "end" && time.value !== "end" && time.unit) return `${grouped(time.value.trim())} ${time.unit}`;
  return `${grouped(String(ticks * model.timescale.count))} ${model.timescale.unit}`;
}

/** Five clock periods each side when a clock is known, else 5 % of the trace each side. */
export function focusWindow(
  request: WaveFocusRequest, ticks: number, model: Pick<DigitalModel, "timescale" | "endTime" | "times">, views: readonly RowView[], clockKey: string | null,
): TimeRange {
  if (request.window) {
    const from = ticksOf(request.window.from, model), to = ticksOf(request.window.to, model);
    if (from !== null && to !== null && to > from) return { from, to };
  }
  let half = Math.max(1, model.endTime * 0.05);
  const store = clockView(views, clockKey)?.store;
  if (store && store.n >= 3) {
    const at = Math.max(0, Math.min(store.n - 3, changeAt(model.times, store, ticks) - 1));
    const period = model.times[store.ts[at + 2]!]! - model.times[store.ts[at]!]!;
    if (period > 0) half = 5 * period;
  }
  return { from: ticks - half, to: ticks + half };
}

/** The name prefix of a focus group (`Failure at ...`), so a new request replaces the previous one. */
const FOCUS_PREFIX = fill(S.focus.group, { time: "" });

/**
 * The rows with the group `Failure at <time>` on top: the wanted signals move into it (so no row is shown twice), and the
 * rows of a previous focus group come back out of it first.
 */
export function focusRows(rows: readonly ViewRow[], name: string, wanted: readonly ViewSignalRow[], previous: string | null): ViewRow[] {
  const flatten = rows.flatMap((row) => (row.type === "group" && row.name === previous && row.name.startsWith(FOCUS_PREFIX) ? row.rows : [row]));
  const found = new Map<string, ViewSignalRow>();
  const taken = new Set(wanted.map(rowKeyOf));
  const strip = (list: readonly ViewRow[]): ViewRow[] => list.flatMap((row): ViewRow[] => {
    if (row.type === "group") return [{ ...row, rows: strip(row.rows) }];
    if (row.type === "signal" && taken.has(rowKeyOf(row))) { found.set(rowKeyOf(row), row); return []; }
    return [row];
  });
  const rest = strip(flatten);
  // A row that was already shown keeps its radix and colour.
  const members = wanted.map((row) => found.get(rowKeyOf(row)) ?? row);
  return [{ type: "group", name, collapsed: false, rows: members }, ...rest];
}
