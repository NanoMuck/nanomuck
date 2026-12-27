/**
 * Derived data of a wave document: the flat row list, the row views (what a row is in the loaded model), display names with a
 * shared scope badge, the value at the cursor and the readout pairs of the cursor bar. Pure; the state holds only the edit
 * (`ViewRow`s), the model is passed in. Names are untrusted text: they only ever reach React text nodes and `fillText`.
 */
import { declCount, keyAt, pathAt, signalAt } from "../model/packed";
import { tickText } from "../model/time";
import { VIEW_FORMAT, VIEW_VERSION, type DigitalModel, type Radix, type Store, type ViewRow, type ViewSignalRow, type WaveViewState } from "../model/types";
import { curveAllowed, type CurveStyle } from "../query/curve";
import { changeAt } from "../query/digital";
import { defaultRadix, formatValue } from "../query/radix";
import { bitIndexOf, bitLabel, bitRowOf, bitStoreOf, stripBits } from "../ui/digital/bits";
import { CURVE_HEIGHT, DEFAULT_ROW_HEIGHT, RULER_HEIGHT, type PaneGeometry } from "../view/layout";
import { cursorsToView, markersToView } from "../view/markers";
import type { CommonState } from "./slices/common";

// ---------------------------------------------------------------------------------------------------------------------
// Rows

/** The identity of a row: the signal's key (path plus range text), a group's name, a divider's label. */
export function rowKeyOf(row: ViewRow): string {
  if (row.type === "signal") return row.key ?? row.path;
  return row.type === "group" ? `group:${row.name}` : `divider:${row.label}`;
}

export interface FlatRow {
  key: string;
  row: ViewRow;
  /** 0 for a top-level row, 1 inside a group. */
  depth: number;
  /** Index of the top-level row this one belongs to. */
  top: number;
}

const flatCache = new WeakMap<readonly ViewRow[], FlatRow[]>();

/** The displayed list: a group's header, then its rows unless it is collapsed. Cached per `rows` array. */
export function flatRows(rows: readonly ViewRow[]): FlatRow[] {
  const cached = flatCache.get(rows);
  if (cached) return cached;
  const out: FlatRow[] = [];
  // An expanded bus (SIG-09) is followed by its bit rows, most significant first; they are derived, not part of `rows`.
  const push = (row: ViewRow, depth: number, top: number): void => {
    out.push({ key: rowKeyOf(row), row, depth, top });
    if (row.type === "signal" && row.expanded === true && (row.bits ?? 0) > 0) {
      const bus = rowKeyOf(row);
      for (let n = 0; n < row.bits!; n++) { const bit = bitRowOf(row, bus, row.bits! - 1 - n); out.push({ key: rowKeyOf(bit), row: bit, depth: depth + 1, top }); }
    }
  };
  rows.forEach((row, top) => {
    push(row, 0, top);
    if (row.type === "group" && !row.collapsed) for (const child of row.rows) push(child, 1, top);
  });
  flatCache.set(rows, out);
  return out;
}

/** Signal rows in the view, collapsed groups included (the `{shown}` of the canvas name). */
export function shownCount(rows: readonly ViewRow[]): number {
  let n = 0;
  for (const row of rows) n += row.type === "signal" ? 1 : row.type === "group" ? row.rows.filter((r) => r.type === "signal").length : 0;
  return n;
}

/** The height of a row that differs from the rest: one that shows a curve. */
const ownHeight = (row: ViewRow): number | undefined => (row.type === "signal" && row.curve ? row.height ?? CURVE_HEIGHT : undefined);

const topsCache = new WeakMap<object, Float64Array | null>();
/** Where every row starts when some have a height of their own, else undefined. The list is remembered, so it must not be changed in place. */
export function rowTopsOf<T>(rows: readonly T[], height: (row: T) => number | undefined): Float64Array | undefined {
  let tops = topsCache.get(rows);
  if (tops === undefined) {
    tops = null;
    if (rows.some((row) => height(row) !== undefined)) {
      tops = new Float64Array(rows.length + 1);
      for (let i = 0; i < rows.length; i++) tops[i + 1] = tops[i]! + (height(rows[i]!) ?? DEFAULT_ROW_HEIGHT);
    }
    topsCache.set(rows, tops);
  }
  return tops ?? undefined;
}

export function geometryFor(pane: { width: number; height: number }, scrollTop: number, rowCount: number, overviewHeight = 0, rowTops?: ArrayLike<number>): PaneGeometry {
  return { width: pane.width, height: pane.height, rulerHeight: RULER_HEIGHT, rowHeight: DEFAULT_ROW_HEIGHT, rowCount, scrollTop, overviewHeight, ...(rowTops ? { rowTops } : {}) };
}

/** The geometry of the rows as the document resolved them. */
export function viewsGeometry(pane: { width: number; height: number }, scrollTop: number, views: readonly RowView[]): PaneGeometry {
  return geometryFor(pane, scrollTop, views.length, 0, rowTopsOf(views, (view) => view.height));
}

export function paneGeometry(state: Pick<CommonState, "pane" | "scrollTop" | "edits">, overviewHeight = 0): PaneGeometry {
  const flat = flatRows(state.edits.present.rows);
  return geometryFor(state.pane, state.scrollTop, flat.length, overviewHeight, rowTopsOf(flat, (entry) => ownHeight(entry.row)));
}

// ---------------------------------------------------------------------------------------------------------------------
// Resolving rows against a model

export interface DeclIndex {
  /** Tells the index where a key is (rows added from the tree know their declaration): saves the scan. */
  remember(key: string, decl: number): void;
  /** The declaration of a row key, or -1 when the file has no such signal. The first miss scans the header once. */
  resolve(key: string): number;
}

export function createDeclIndex(model: Pick<DigitalModel, "header">): DeclIndex {
  const map = new Map<string, number>();
  let scanned = false;
  const scan = (): void => {
    scanned = true;
    const count = declCount(model.header);
    for (let decl = 0; decl < count; decl++) { const key = keyAt(model.header, decl); if (!map.has(key)) map.set(key, decl); }
  };
  return {
    remember(key, decl) { map.set(key, decl); },
    resolve(key) {
      const known = map.get(key);
      if (known !== undefined) return known;
      if (!scanned) scan();
      return map.get(key) ?? -1;
    },
  };
}

export interface RowView {
  key: string;
  /** Index in the flat list. */
  index: number;
  depth: number;
  kind: "signal" | "group" | "divider";
  /** Hierarchical path without the range (what `onProbe` gets); the group's name or the divider's label for those kinds. */
  path: string;
  /** The scope part of the path (`TOP.tb`), empty for a top-level signal. */
  scopePath: string;
  /** The leaf plus the range: `count [7:0]`. */
  label: string;
  decl: number;
  store: Store | null;
  width: number;
  /** The radix in effect: the row's, else hex for a bus and none for a scalar. */
  radix: Radix | undefined;
  names: Record<string, string> | null;
  /** 1 to 8, an index into the trace palette: the row's own (the store gives every signal one), else cycling in row order (SIG-12). */
  color: number;
  alias: boolean;
  /** The path of the signal it is another name of. */
  aliasOf?: string;
  /** The file has no such signal (a saved view from another run). */
  missing: boolean;
  collapsed: boolean;
  /** An expanded bus: its bit rows follow it (W4). */
  expanded?: boolean;
  /** A bus drawn as a curve. */
  curve?: CurveStyle;
  /** The row's own height, when it has one (`ownHeight`). */
  height?: number;
  /** A derived row of one bit: the key of its bus and the bit, 0 for the least significant (W4). Its `store` is built when first read. */
  bitOf?: string;
  bit?: number;
}

export function buildRowViews(model: DigitalModel, rows: readonly ViewRow[], index: DeclIndex): RowView[] {
  const flat = flatRows(rows);
  let ordinal = 0;
  let lastColor = 1;
  return flat.map((entry, at): RowView => {
    const row = entry.row;
    if (row.type !== "signal") {
      return {
        key: entry.key, index: at, depth: entry.depth, kind: row.type, path: row.type === "group" ? row.name : row.label, scopePath: "",
        label: row.type === "group" ? row.name : row.label, decl: -1, store: null, width: 0, radix: undefined, names: null,
        color: row.type === "group" && row.color ? row.color : 1, alias: false, missing: false, collapsed: row.type === "group" && row.collapsed,
      };
    }
    if (row.bitOf !== undefined && row.bit !== undefined) return bitView(model, entry.key, entry.depth, at, row, index, lastColor);
    const decl = index.resolve(entry.key);
    const tall = ownHeight(row);
    const own = row.color && row.color >= 1 && row.color <= 8 ? row.color : 0;
    const color = own || (ordinal % 8) + 1;
    lastColor = color;
    ordinal++;
    if (decl < 0) {
      const dot = row.path.lastIndexOf(".");
      return {
        key: entry.key, index: at, depth: entry.depth, kind: "signal", path: row.path, scopePath: dot < 0 ? "" : row.path.slice(0, dot),
        label: dot < 0 ? row.path : row.path.slice(dot + 1), decl: -1, store: null, width: 1, radix: row.radix, names: row.names ?? null,
        color, alias: false, missing: true, collapsed: false, ...(tall === undefined ? {} : { height: tall }),
      };
    }
    const meta = signalAt(model, decl);
    const scopePath = meta.path.length > meta.leaf.length ? meta.path.slice(0, meta.path.length - meta.leaf.length - 1) : "";
    const store = meta.store >= 0 ? model.stores[meta.store] ?? null : null;
    const curve = row.curve && curveAllowed(store, meta.width) ? { line: row.curve === "line", signed: row.signed === true } : undefined;
    return {
      key: entry.key, index: at, depth: entry.depth, kind: "signal", path: meta.path, scopePath, label: meta.label, decl, width: meta.width,
      // A curve is about numbers, so its value reads as one until the row gets a radix of its own.
      store, radix: row.radix ?? (curve ? curve.signed ? "sdec" : "udec" : defaultRadix(meta.width)), names: row.names ?? null,
      color, alias: meta.alias, ...(meta.alias && meta.aliasOf !== undefined && meta.aliasOf !== decl ? { aliasOf: pathAt(model.header, meta.aliasOf) } : {}),
      missing: false, collapsed: false, ...(row.expanded === true ? { expanded: true } : {}),
      ...(curve ? { curve } : {}), ...(tall === undefined ? {} : { height: tall }),
    };
  });
}

/** A derived row that shows one bit of a bus (SIG-09): the bus's name and colour and a single-bit store, built the first time something reads it. */
function bitView(model: DigitalModel, key: string, depth: number, at: number, row: ViewSignalRow, index: DeclIndex, color: number): RowView {
  const bus = row.bitOf!;
  const pos = row.bit!;
  const decl = index.resolve(bus);
  if (decl < 0) {
    const leaf = row.path.slice(row.path.lastIndexOf(".") + 1);
    return { key, index: at, depth, kind: "signal", path: row.path, scopePath: "", label: bitLabel(leaf, pos), decl: -1, store: null, width: 1, radix: undefined, names: null, color, alias: false, missing: true, collapsed: false, bitOf: bus, bit: pos };
  }
  const meta = signalAt(model, decl);
  const scopePath = meta.path.length > meta.leaf.length ? meta.path.slice(0, meta.path.length - meta.leaf.length - 1) : "";
  const source = meta.store >= 0 ? model.stores[meta.store] ?? null : null;
  const view: RowView = {
    key, index: at, depth, kind: "signal", path: meta.path, scopePath, label: bitLabel(meta.leaf, bitIndexOf(pos, meta.range)), decl, store: null, width: 1,
    radix: undefined, names: null, color: row.color && row.color >= 1 && row.color <= 8 ? row.color : color, alias: false, missing: false, collapsed: false, bitOf: bus, bit: pos,
  };
  let built: Store | null | undefined;
  Object.defineProperty(view, "store", { enumerable: true, configurable: true, get: () => (built === undefined ? (built = source ? bitStoreOf(source, meta.width, pos) : null) : built) });
  return view;
}

// ---------------------------------------------------------------------------------------------------------------------
// Names: a shared scope shown once, the shortest unique suffix otherwise (4.3)

export interface DisplayNames {
  /** The scope every signal row shares (`TOP.tb`), or "" when there is none. */
  badge: string;
  /** One label per row view, in the same order. */
  labels: string[];
}

export function displayNames(views: readonly RowView[]): DisplayNames {
  const signals = views.filter((v) => v.kind === "signal");
  const segments = signals.map((v) => (v.scopePath ? v.scopePath.split(".") : []));
  let common: string[] = segments.length > 0 ? segments[0]! : [];
  for (const parts of segments) {
    let k = 0;
    while (k < common.length && k < parts.length && common[k] === parts[k]) k++;
    common = common.slice(0, k);
  }
  const rest = segments.map((parts) => parts.slice(common.length));
  const depth = rest.map(() => 0);
  const text = (i: number): string => {
    const parts = rest[i]!;
    const tail = depth[i]! > 0 ? parts.slice(Math.max(0, parts.length - depth[i]!)) : [];
    return tail.length > 0 ? `${tail.join(".")}.${signals[i]!.label}` : signals[i]!.label;
  };
  for (let round = 0; round < 64; round++) {
    const seen = new Map<string, number[]>();
    for (let i = 0; i < signals.length; i++) {
      const t = text(i);
      const list = seen.get(t);
      if (list) list.push(i); else seen.set(t, [i]);
    }
    let changed = false;
    for (const group of seen.values()) {
      if (group.length < 2) continue;
      for (const i of group) if (depth[i]! < rest[i]!.length) { depth[i] = depth[i]! + 1; changed = true; }
    }
    if (!changed) break;
  }
  const byKey = new Map<string, string>();
  signals.forEach((v, i) => byKey.set(v.key, text(i)));
  return { badge: common.join("."), labels: views.map((v) => (v.kind === "signal" ? byKey.get(v.key) ?? v.label : v.label)) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Values at the cursor (MRK-01)

export interface RowValue {
  text: string;
  /** Any bit is x or z: the value column marks it. */
  unknown: boolean;
}

/** The value of a row at `t`: its last change at or before it, `x` before the first change, `-` for a signal never dumped. */
export function rowValue(model: Pick<DigitalModel, "times">, view: RowView, t: number): RowValue {
  if (view.kind !== "signal" || view.missing) return { text: "", unknown: false };
  const store = view.store;
  if (!store || store.n === 0) return { text: "-", unknown: false };
  const i = changeAt(model.times, store, t);
  if (i < 0) return { text: "x", unknown: true };
  const text = formatValue(store, view.width, i, view.radix, view.names);
  const body = text.startsWith("0x") || text.startsWith("0b") || text.startsWith("0o") ? text.slice(2) : text;
  return { text, unknown: store.kind !== "str" && store.kind !== "real" && /[xzXZ]/.test(body) };
}

export interface ReadoutPair { label: string; value: string }

/** Up to `limit` `name = value` pairs, selected rows first, then displayed order, and how many more there were. */
export function readoutPairs(
  views: readonly RowView[], labels: readonly string[], selected: ReadonlySet<string>, value: (view: RowView) => string, limit = 4,
): { pairs: ReadoutPair[]; more: number } {
  const order = views.map((_, i) => i).filter((i) => views[i]!.kind === "signal" && !views[i]!.missing);
  const chosen = [...order.filter((i) => selected.has(views[i]!.key)), ...order.filter((i) => !selected.has(views[i]!.key))];
  const pairs = chosen.slice(0, limit).map((i) => ({ label: labels[i] ?? views[i]!.label, value: value(views[i]!) }));
  return { pairs, more: Math.max(0, chosen.length - pairs.length) };
}

// ---------------------------------------------------------------------------------------------------------------------
// The persisted shape (getState)

export function toViewState(
  state: Pick<CommonState, "mode" | "edits" | "view" | "cursors" | "markers" | "layout">, meta: { key: string; timescale: string; fingerprint: string },
): WaveViewState {
  return {
    format: VIEW_FORMAT, version: VIEW_VERSION, kind: state.mode, key: meta.key, timescale: meta.timescale, fingerprint: meta.fingerprint,
    rows: [...stripBits(state.edits.present.rows)], viewport: { from: tickText(state.view.from), to: tickText(state.view.to) },
    cursors: cursorsToView(state.cursors), markers: markersToView(state.markers), layout: { nameWidth: state.layout.nameWidth, valueWidth: state.layout.valueWidth },
  };
}
