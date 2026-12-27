/**
 * The saved view (docs/WAVEFORM_V2.md PER-01 and 5.7): the hand-written validator of `WaveViewState` and its migrations,
 * the stable serialisation of a view file, the view key, the file name, the fingerprint and the rule that says whether a
 * view fits the data. Pure functions: no storage and no network here (state/session.ts and integration/ do those).
 * Everything that comes from a file is untrusted: objects are rebuilt field by field, never copied or merged.
 */
import {
  VIEW_FORMAT, VIEW_VERSION, type Radix, type ViewCursors, type ViewExpr, type ViewLane, type ViewMarker, type ViewMeasure,
  type ViewRow, type ViewRuns, type ViewSignalRow, type ViewThreshold, type WaveViewState,
} from "../model/types";
import { LIMITS } from "../parse/limits";
import { CURVE_HEIGHTS } from "../view/layout";

export const VIEW_FOLDER = "waveform-views";
export const VIEW_SUFFIX = ".sbview.json";
const EARLIER_VIEW_FORMAT = "siliconbench.waveform-view"; // until 0.5.0-rc.3; read, never written
/** Groups nest at most this deep. */
export const MAX_GROUP_DEPTH = 8;
const MAX_LANES = 64, MAX_TRACES = 512, MAX_ITEMS = 64, MAX_NAMES = 4096;

// ---------------------------------------------------------------------------------------------------------------------
// SHA-256 (synchronous, so a key and a fingerprint need no promise; checked against the published test vectors)

const K = Uint32Array.from([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const rotr = (x: number, n: number): number => ((x >>> n) | (x << (32 - n))) >>> 0;

export function sha256Hex(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const padded = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const data = new DataView(padded.buffer);
  data.setUint32(padded.length - 8, Math.floor((bytes.length * 8) / 0x100000000));
  data.setUint32(padded.length - 4, (bytes.length * 8) >>> 0);
  const h = Uint32Array.from([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = data.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15]!, y = w[i - 2]!;
      w[i] = w[i - 16]! + (rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3)) + w[i - 7]! + (rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10));
    }
    let a = h[0]!, b = h[1]!, c = h[2]!, d = h[3]!, e = h[4]!, f = h[5]!, g = h[6]!, last = h[7]!;
    for (let i = 0; i < 64; i++) {
      const t1 = (last + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i]! + w[i]!) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      last = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    [a, b, c, d, e, f, g, last].forEach((value, i) => { h[i] = h[i]! + value; });
  }
  return Array.from(h, (value) => value.toString(16).padStart(8, "0")).join("");
}

// ---------------------------------------------------------------------------------------------------------------------
// Keys, file names, fingerprint

/**
 * The identity of a trace inside a project: the project-relative path, plus the analysis kind (`tran`, `ac`, ... or a
 * testbench id) for a run output, never the job id, so a re-run finds the same view.
 */
export function viewKey(path: string, analysis?: string | null, bench?: string | null): string {
  const clean = path.replace(/\\/g, "/").replace(/^(\.\/)+/, "");
  const keyed = analysis ? `${clean}#${analysis}` : clean;
  return bench ? `${keyed}@${bench}` : keyed;
}

/** Device names Windows reserves whatever the extension. */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

export function viewFileName(key: string): string {
  let base = key.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
  if (base.startsWith(".")) base = `_${base.slice(1)}`;
  if (RESERVED.test(base)) base = `_${base}`.slice(0, 80);
  if (base !== key || base === "") base = `${base}-${sha256Hex(key).slice(0, 8)}`;
  return `${base}${VIEW_SUFFIX}`;
}

export const viewFilePath = (key: string): string => `${VIEW_FOLDER}/${viewFileName(key)}`;

/** 8 hex characters of the SHA-256 of the sorted names joined with the x-axis name and the timescale. */
export function viewFingerprint(names: Iterable<string>, xName: string, timescale: string): string {
  return sha256Hex(`${[...names].sort().join("\n")}\n${xName}\n${timescale}`).slice(0, 8);
}

// ---------------------------------------------------------------------------------------------------------------------
// Serialisation

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== "object") return value;
  const source = value as Record<string, unknown>;
  return Object.fromEntries(Object.keys(source).filter((k) => source[k] !== undefined).sort().map((k) => [k, sortKeys(source[k])]));
}

/** The text of a view file: UTF-8, LF, two-space indent, sorted keys, no timestamps, so diffs are stable. */
export function serializeView(state: WaveViewState): string {
  return `${JSON.stringify(sortKeys(state), null, 2)}\n`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Validation and migration

export type ViewMigration = (view: Record<string, unknown>) => Record<string, unknown>;
/** `VIEW_MIGRATIONS[n]` turns a version n view into version n + 1. Version 1 is the first, so there is none yet. */
export const VIEW_MIGRATIONS: Readonly<Record<number, ViewMigration>> = Object.freeze({});

/** Applies the pure migrations from `from` to `to`; null when a step is missing or throws. */
export function migrateView(
  view: Record<string, unknown>, from: number, to: number = VIEW_VERSION, table: Readonly<Record<number, ViewMigration>> = VIEW_MIGRATIONS,
): Record<string, unknown> | null {
  let current = view;
  for (let version = from; version < to; version++) {
    const step = Object.prototype.hasOwnProperty.call(table, version) ? table[version] : undefined;
    if (!step) return null;
    try { current = { ...step(current), version: version + 1 }; } catch { return null; }
  }
  return current;
}

export interface ValidatedView {
  state: WaveViewState | null;
  /** What was dropped or trimmed, or why the view was rejected. */
  problems: string[];
  /** The file was written by a newer version: the default view opens and the file is not overwritten. */
  newer: boolean;
}

type Raw = Record<string, unknown>;
const isRaw = (value: unknown): value is Raw => value !== null && typeof value === "object" && !Array.isArray(value);
/** An own property only: `constructor` or `__proto__` in a file never reach a prototype. */
const own = (source: Raw, name: string): unknown => (Object.prototype.hasOwnProperty.call(source, name) ? source[name] : undefined);
const UNSAFE = new Set(["__proto__", "constructor", "prototype"]);
const DECIMAL = /^-?\d+(\.\d+)?([eE][+-]?\d{1,4})?$/;
const RADIXES: readonly Radix[] = ["hex", "udec", "sdec", "bin", "oct", "ascii", "names"];

const text = (value: unknown): string | null => (typeof value === "string" ? value.slice(0, LIMITS.maxViewString) : null);
/** A name that identifies something: too long is refused, never cut. */
const ident = (value: unknown): string | null => (typeof value === "string" && value.length > 0 && value.length <= LIMITS.maxViewString ? value : null);
const decimal = (value: unknown): string | null => (typeof value === "string" && value.length <= 64 && DECIMAL.test(value) && Number.isFinite(Number(value)) ? value : null);
const finite = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const colour = (value: unknown): number | undefined => (Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 8 ? (value as number) : undefined);

class Problems {
  readonly list: string[] = [];
  add(message: string): void { if (this.list.length < 50 && !this.list.includes(message)) this.list.push(message); }
}

/** At most `max` items of an array that `read` accepts. */
function list<T>(value: unknown, max: number, what: string, problems: Problems, read: (item: unknown) => T | null): T[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) { problems.add(`${what}: not a list`); return []; }
  const out: T[] = [];
  for (let i = 0; i < value.length; i++) {
    if (out.length >= max) { problems.add(`${what}: trimmed to ${max}`); break; }
    const item = read(value[i]);
    if (item === null) problems.add(`${what}: an invalid entry was dropped`); else out.push(item);
  }
  return out;
}

function valueNames(value: unknown, problems: Problems): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (!isRaw(value)) { problems.add("names: not a table"); return undefined; }
  const entries: [string, string][] = [];
  for (const key of Object.keys(value)) {
    const name = text(value[key]);
    if (entries.length >= MAX_NAMES || !/^-?[0-9a-zA-Z]{1,64}$/.test(key) || UNSAFE.has(key) || name === null) { problems.add("names: an invalid entry was dropped"); continue; }
    entries.push([key, name]);
  }
  return Object.fromEntries(entries);
}

function viewRows(value: unknown, problems: Problems): ViewRow[] {
  let left: number = LIMITS.maxViewRows;
  const walk = (input: unknown, depth: number): ViewRow[] => {
    if (!Array.isArray(input)) { if (input !== undefined) problems.add("rows: not a list"); return []; }
    const out: ViewRow[] = [];
    for (let i = 0; i < input.length; i++) {
      if (left <= 0) { problems.add(`rows: trimmed to ${LIMITS.maxViewRows}`); break; }
      const raw: unknown = input[i];
      if (!isRaw(raw)) { problems.add("rows: an invalid entry was dropped"); continue; }
      const type = own(raw, "type");
      if (type === "signal") {
        const path = ident(own(raw, "path"));
        if (path === null) { problems.add("rows: a signal without a valid path was dropped"); continue; }
        left--;
        const row: ViewSignalRow = { type: "signal", path };
        const key = ident(own(raw, "key")), radix = own(raw, "radix") as Radix, color = colour(own(raw, "color")), expanded = own(raw, "expanded");
        const names = valueNames(own(raw, "names"), problems);
        if (key !== null) row.key = key;
        if (RADIXES.includes(radix)) row.radix = radix; else if (radix !== undefined) problems.add("rows: an unknown radix was dropped");
        if (color !== undefined) row.color = color;
        if (typeof expanded === "boolean") row.expanded = expanded;
        if (names) row.names = names;
        const curve = own(raw, "curve"), height = finite(own(raw, "height"));
        if (curve === "steps" || curve === "line") row.curve = curve;
        if (row.curve || curve === undefined) {
          if (own(raw, "signed") === true) row.signed = true;
          if (height !== null) row.height = Math.round(Math.min(CURVE_HEIGHTS[CURVE_HEIGHTS.length - 1]!, Math.max(CURVE_HEIGHTS[0], height)));
        } else problems.add("rows: an unknown kind of curve was dropped");
        out.push(row);
      } else if (type === "group") {
        if (depth >= MAX_GROUP_DEPTH) { problems.add("rows: groups nested too deeply were dropped"); continue; }
        left--;
        const color = colour(own(raw, "color"));
        out.push({ type: "group", name: text(own(raw, "name")) ?? "", collapsed: own(raw, "collapsed") === true, ...(color === undefined ? {} : { color }), rows: walk(own(raw, "rows"), depth + 1) });
      } else if (type === "divider") {
        left--;
        out.push({ type: "divider", label: text(own(raw, "label")) ?? "" });
      } else problems.add("rows: an unknown row type was dropped");
    }
    return out;
  };
  return walk(value, 0);
}

function viewCursors(value: unknown, problems: Problems): ViewCursors {
  const raw = isRaw(value) ? value : {};
  if (!isRaw(value)) problems.add("cursors: missing");
  return { a: decimal(own(raw, "a")), b: decimal(own(raw, "b")), active: own(raw, "active") === "b" ? "b" : "a", snap: own(raw, "snap") !== false };
}

function viewLane(value: unknown, problems: Problems): ViewLane | null {
  if (!isRaw(value)) return null;
  const id = ident(own(value, "id")), unit = text(own(value, "unit"));
  if (id === null || unit === null) return null;
  const scale = own(value, "scale"), range = own(value, "range"), abs = own(value, "abs");
  const lo = Array.isArray(range) && range.length === 2 ? finite(range[0]) : null, hi = Array.isArray(range) && range.length === 2 ? finite(range[1]) : null;
  return {
    id, unit, traces: list(own(value, "traces"), MAX_TRACES, "lane traces", problems, ident), scale: scale === "log" || scale === "db" ? scale : "lin",
    range: lo !== null && hi !== null && hi > lo ? [lo, hi] : null, lock: own(value, "lock") === true, logic: own(value, "logic") === true,
    ...(abs === true ? { abs: true } : {}),
  };
}

function viewRuns(value: unknown, problems: Problems): ViewRuns | undefined {
  if (!isRaw(value)) return undefined;
  const by = own(value, "colourBy");
  const files = list(own(value, "files"), MAX_ITEMS, "runs", problems, (item) => {
    if (!isRaw(item)) return null;
    const key = ident(own(item, "key")), label = text(own(item, "label"));
    return key === null ? null : { key, visible: own(item, "visible") !== false, ...(label === null ? {} : { label }) };
  });
  return { files, colourBy: by === "auto" || by === "run" || by === "corner" ? by : "trace" };
}

function viewMeasure(value: unknown): ViewMeasure | null {
  if (!isRaw(value)) return null;
  const kind = ident(own(value, "kind"));
  if (kind === null) return null;
  const out: ViewMeasure = { kind };
  const trace = ident(own(value, "trace")), from = decimal(own(value, "from")), to = decimal(own(value, "to")), args = own(value, "args");
  if (trace !== null) out.trace = trace;
  if (from !== null) out.from = from;
  if (to !== null) out.to = to;
  if (isRaw(args)) {
    const entries: [string, string | number | boolean][] = [];
    for (const key of Object.keys(args).slice(0, MAX_ITEMS)) {
      const item = args[key];
      if (UNSAFE.has(key) || key.length > 64) continue;
      if (typeof item === "string") entries.push([key, item.slice(0, LIMITS.maxViewString)]);
      else if (typeof item === "boolean" || finite(item) !== null) entries.push([key, item as number | boolean]);
    }
    out.args = Object.fromEntries(entries);
  }
  return out;
}

const reject = (why: string, newer = false): ValidatedView => ({ state: null, problems: [why], newer });

export function validateViewState(input: unknown, migrations: Readonly<Record<number, ViewMigration>> = VIEW_MIGRATIONS): ValidatedView {
  if (!isRaw(input)) return reject("not a view");
  const format = own(input, "format");
  if (format !== VIEW_FORMAT && format !== EARLIER_VIEW_FORMAT) return reject("not a waveform view");
  const version = own(input, "version");
  if (typeof version !== "number" || !Number.isInteger(version) || version < 0) return reject("no valid version");
  if (version > VIEW_VERSION) return reject(`version ${version} is newer than ${VIEW_VERSION}`, true);
  const raw = version === VIEW_VERSION ? input : migrateView(input, version, VIEW_VERSION, migrations);
  if (!raw) return reject(`version ${version} cannot be migrated`);
  const kind = own(raw, "kind");
  if (kind !== "digital" && kind !== "analog") return reject("unknown kind");
  const problems = new Problems();
  const viewport = own(raw, "viewport"), layout = own(raw, "layout");
  const from = isRaw(viewport) ? decimal(own(viewport, "from")) : null, to = isRaw(viewport) ? decimal(own(viewport, "to")) : null;
  if (from === null || to === null) problems.add("viewport: invalid");
  const width = (name: string, initial: number): number => (isRaw(layout) ? finite(own(layout, name)) ?? initial : initial);
  const fingerprint = own(raw, "fingerprint");
  const state: WaveViewState = {
    format: VIEW_FORMAT, version: VIEW_VERSION, kind, key: text(own(raw, "key")) ?? "", timescale: text(own(raw, "timescale")) ?? "",
    fingerprint: typeof fingerprint === "string" && /^[0-9a-f]{8}$/.test(fingerprint) ? fingerprint : "",
    rows: viewRows(own(raw, "rows"), problems),
    viewport: from !== null && to !== null ? { from, to } : { from: "0", to: "0" },
    cursors: viewCursors(own(raw, "cursors"), problems),
    markers: list<ViewMarker>(own(raw, "markers"), LIMITS.maxViewMarkers, "markers", problems, (item) => {
      if (!isRaw(item)) return null;
      const name = text(own(item, "name")), time = decimal(own(item, "time"));
      return name === null || time === null ? null : { name, time };
    }),
    layout: { nameWidth: width("nameWidth", 160), valueWidth: width("valueWidth", 96) },
  };
  if (own(raw, "subset") !== undefined) state.subset = list(own(raw, "subset"), LIMITS.maxViewRows, "subset", problems, ident);
  if (own(raw, "lanes") !== undefined) state.lanes = list(own(raw, "lanes"), MAX_LANES, "lanes", problems, (item) => viewLane(item, problems));
  if (own(raw, "hidden") !== undefined) state.hidden = list(own(raw, "hidden"), MAX_TRACES, "hidden", problems, ident);
  const xScale = own(raw, "xScale");
  if (xScale === "lin" || xScale === "log") state.xScale = xScale;
  const runs = viewRuns(own(raw, "runs"), problems);
  if (runs) state.runs = runs;
  if (own(raw, "thresholds") !== undefined) {
    state.thresholds = list<ViewThreshold>(own(raw, "thresholds"), MAX_ITEMS, "thresholds", problems, (item) => {
      if (!isRaw(item)) return null;
      const trace = ident(own(item, "trace")), value = finite(own(item, "value")), name = text(own(item, "name"));
      return trace === null || value === null ? null : { trace, value, ...(name === null ? {} : { name }) };
    });
  }
  if (own(raw, "exprs") !== undefined) {
    state.exprs = list<ViewExpr>(own(raw, "exprs"), MAX_ITEMS, "exprs", problems, (item) => {
      if (!isRaw(item)) return null;
      const name = ident(own(item, "name")), expr = ident(own(item, "expr"));
      return name === null || expr === null ? null : { name, expr };
    });
  }
  if (own(raw, "measures") !== undefined) state.measures = list(own(raw, "measures"), MAX_ITEMS, "measures", problems, viewMeasure);
  return { state, problems: problems.list, newer: false };
}

/** The text of a view file: too large or unreadable text is rejected before anything is built from it. */
export function parseViewText(source: string, migrations: Readonly<Record<number, ViewMigration>> = VIEW_MIGRATIONS): ValidatedView {
  if (source.length > LIMITS.maxViewBytes || new TextEncoder().encode(source).length > LIMITS.maxViewBytes) return reject("the file is too large");
  let value: unknown;
  try { value = JSON.parse(source.charCodeAt(0) === 0xfeff ? source.slice(1) : source); } catch { return reject("not valid JSON"); }
  try { return validateViewState(value, migrations); } catch { return reject("the view could not be read"); }
}

// ---------------------------------------------------------------------------------------------------------------------
// Does a view fit the data?

export interface DataIdentity {
  kind: "digital" | "analog";
  /** Digital: the timescale; analog: the x-axis name and unit. */
  timescale: string;
  /** Signal paths or trace names of the data. */
  names: ReadonlySet<string>;
}

/** The signals (digital) or traces (analog) a view shows. */
export function referencedNames(view: WaveViewState): string[] {
  const out = new Set<string>();
  const walk = (rows: readonly ViewRow[]): void => {
    for (const row of rows) { if (row.type === "signal") out.add(row.path); else if (row.type === "group") walk(row.rows); }
  };
  walk(view.rows);
  const computed = new Set((view.exprs ?? []).map((e) => e.name));
  for (const lane of view.lanes ?? []) for (const trace of lane.traces) if (!computed.has(trace)) out.add(trace);
  return [...out];
}

/** The same signal of the same test in the file of another simulator: Verilator writes an outer scope `TOP`, Icarus does not. */
export const otherPath = (path: string): string => (path.startsWith("TOP.") ? path.slice(4) : `TOP.${path}`);

/** Not applied when the kind or the x axis and timescale differ, or when more than half of what the view shows is missing. */
export function matchView(view: WaveViewState, data: DataIdentity): { ok: boolean; missing: string[] } {
  const wanted = referencedNames(view);
  const missing = wanted.filter((name) => !data.names.has(name) && !(data.kind === "digital" && data.names.has(otherPath(name))));
  const ok = view.kind === data.kind && view.timescale === data.timescale && missing.length * 2 <= wanted.length;
  return { ok, missing };
}
