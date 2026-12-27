/**
 * Waveform viewer v2: the public types of the data model.
 *
 * FROZEN by milestone W0 (docs/WAVEFORM_V2.md 5.2, 5.3, 5.7, 5.12). The digital part is owned afterwards by W1a, the
 * analog part by W1b (in its own commit); any change after W0 widens a type (optional fields, new union members) and
 * says so in the commit message, so the milestones that build on the contract keep compiling.
 *
 * This file holds types and the small constant tables that name a union. It has no behaviour and no imports, so the
 * worker, the node tests and the UI can all use it.
 */

// ---------------------------------------------------------------------------------------------------------------------
// Time and values

/** One state of a four-state (plus the VHDL extension) value: 0, 1, x, z, u, w, l, h, - (the VHDL states are kept). */
export type StateCode = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
export const STATE_CHARS = ["0", "1", "x", "z", "u", "w", "l", "h", "-"] as const;

export type TimeUnit = "s" | "ms" | "us" | "ns" | "ps" | "fs" | "ticks";

/**
 * The `$timescale` of a VCD. The standard allows a count of 1, 10 or 100; hand-written files carry others (fixture
 * `03-ts-odd-multiplier`: 5 ns) and are accepted, so `count` is any positive integer. A file without a timescale is
 * `{ count: 1, unit: "ticks" }`: raw ticks are shown and no unit is invented.
 */
export interface TimeScale {
  count: number;
  unit: TimeUnit;
}

// ---------------------------------------------------------------------------------------------------------------------
// Declarations

/** VCD variable types (IEEE 1364 and 1800). `other` stands for a type this version does not know. */
export const VAR_TYPES = [
  "wire", "reg", "integer", "parameter", "real", "realtime", "time", "event", "string",
  "supply0", "supply1", "tri", "triand", "trior", "trireg", "tri0", "tri1", "wand", "wor",
  "port", "bit", "logic", "int", "shortint", "longint", "byte", "shortreal", "enum", "sparray", "other",
] as const;
export type VarType = (typeof VAR_TYPES)[number];

/** `$scope` kinds (1364 and 1800); `other` stands for a kind this version does not know. */
export const SCOPE_KINDS = [
  "module", "task", "function", "begin", "fork", "generate", "class", "interface", "package", "program",
  "vhdl_architecture", "vhdl_record", "vhdl_generate", "other",
] as const;
export type ScopeKind = (typeof SCOPE_KINDS)[number];

/** A scope of the hierarchy, decoded from the packed header (`parent` is -1 for a top scope). */
export interface Scope {
  id: number;
  name: string;
  parent: number;
  kind: ScopeKind;
  /** Dotted path from the top scope: `TOP.tb.dut`. */
  path: string;
}

/**
 * One declared `$var`, decoded on demand from the `PackedHeader` (visible rows and filter hits only: no object per
 * signal is ever built for a whole header). Aliases (one id code, several `$var`) are signals of their own that share
 * one store.
 */
export interface SignalMeta {
  /** Index of the declaration in the header (declaration order). */
  id: number;
  /** Hierarchical path WITHOUT the range: `TOP.tb.count`. This is what `onProbe` receives. */
  path: string;
  /** `path` plus the range text, unique per declaration: `TOP.tb.count [7:0]`. Per-bit declarations stay distinct. */
  key: string;
  leaf: string;
  scope: number;
  type: VarType;
  width: number;
  range?: [msb: number, lsb: number];
  /** Display only: the leaf plus the range, `count [7:0]`. */
  label: string;
  /** Index into `DigitalModel.stores`; -1 when the signal was not loaded (a subset load). */
  store: number;
  alias: boolean;
  aliasOf?: number;
  /** The store's change count (constants have 0 or 1). */
  changes: number;
}

/** Layout of `PackedHeader.flags`: bits 0-4 the VarType index into VAR_TYPES, bit 5 alias, bits 6-7 the range kind. */
export const HEADER_FLAG = {
  typeMask: 0x1f,
  alias: 0x20,
  rangeShift: 6,
  /** Range kinds stored in bits 6-7. */
  rangeNone: 0,
  rangeBus: 1,
  rangeBit: 2,
} as const;

/**
 * What the worker transfers when `$enddefinitions` has been read: no object per signal, only one UTF-8 name blob and
 * typed columns (500,000 signals post in 12 ms against 196 to 805 ms as objects; budget B20). Declaration `i` has its
 * name in `names[nameOff[i] .. nameOff[i + 1])`; scope `s` likewise in `scopeNames` / `scopeOff`.
 */
export interface PackedHeader {
  names: Uint8Array;
  nameOff: Uint32Array;
  scope: Uint32Array;
  width: Uint32Array;
  store: Uint32Array;
  /** See HEADER_FLAG: var type, alias, range kind. */
  flags: Uint8Array;
  rangeMsb: Int32Array;
  rangeLsb: Int32Array;
  scopeNames: Uint8Array;
  scopeOff: Uint32Array;
  scopeParent: Uint32Array;
  /** Index into SCOPE_KINDS. */
  scopeKind: Uint8Array;
}

// ---------------------------------------------------------------------------------------------------------------------
// Digital model

export type StoreKind = "bit" | "vec" | "real" | "str" | "event";

/** The changes of one distinct id code; aliases share it. Immutable once the model is done. */
export interface Store {
  kind: StoreKind;
  /** Number of changes. */
  n: number;
  /** Index into `DigitalModel.times`, sorted; glitches (several changes at one time) repeat an index. */
  ts: Uint32Array;
  /** bit: one StateCode per change. */
  state?: Uint8Array;
  /** vec: `ceil(width / 32)` words per change, value bits. str: one table index per change (stride 1). */
  words?: Uint32Array;
  stride?: number;
  /** vec: lazy plane, a set bit is x or z. */
  unknown?: Uint32Array;
  /** vec: lazy plane, a set bit is z (a subset of `unknown`): tells z from x. */
  zplane?: Uint32Array;
  /** real: one value per change. */
  f64?: Float64Array;
  /** str: the string table, at most 64 MiB in total. */
  strings?: string[];
  /**
   * vec: change index to the canonical text (most significant bit first) of the changes that hold a VHDL-only state
   * (u w l h -). Their bits are also set in `unknown`, so a reader that ignores `ext` sees x. Rare (GHDL traces), so a
   * map and not a plane. Added by W1a; optional, so earlier readers keep compiling.
   */
  ext?: Map<number, string>;
}

export interface ModelStats {
  /** Bytes read from the source. */
  bytes: number;
  changes: number;
  /** The typed arrays' byte length (B6: `4·changes + Σ payload + 8·timestamps` within 1 %). */
  modelBytes: number;
  loadMs: number;
  /** Records that repeated the signal's current value (`$dumpall`, the same value again) and were therefore not kept. */
  repeats?: number;
}

export type IssueKind =
  | "skipped-line" | "time-order" | "inexact-time" | "truncated" | "width-limit" | "name-limit" | "depth-limit"
  /** CSV: a row whose cell count differs, a backward x, a non-finite cell, a phase file that does not match. */
  | "skipped-row" | "x-order" | "non-finite" | "phase-mismatch"
  /** CSV: a column without one number in it was left out (a text column). Added by W1b. */
  | "skipped-column";

export interface Issue {
  kind: IssueKind;
  /** 1-based line of the file, or null when the issue has no line. */
  line: number | null;
  message: string;
}

export interface DigitalModel {
  kind: "digital";
  /** Distinct timestamps that carry a change, ascending. A step exists only if a change follows it. */
  times: Float64Array;
  /** The last timestamp seen, even without a change. */
  endTime: number;
  timescale: TimeScale;
  /**
   * Declarations and scopes in packed form. `SignalMeta` and `Scope` objects are decoded from it on demand
   * (model/packed.ts): the spec's `signals: SignalMeta[]` is this decoded view, never a 200,000-entry array.
   */
  header: PackedHeader;
  stores: Store[];
  /** `$dumpoff` regions as [start, end) pairs, in times: drawn "not dumped", not x. */
  gaps: Float64Array;
  /** The first 100 issues with line numbers; `issuesCounted` is the total, kept ones included. */
  issues: Issue[];
  issuesCounted: number;
  producer?: string;
  stats: ModelStats;
  /**
   * Exact decimal text of the timestamps above 2^53 ticks, by index into `times`, and of `endTime` when it is one of
   * them. `times` then holds the nearest double, nudged up by one step where two exact times would share a double, so it
   * stays strictly increasing (model/time.ts: `timeText`, `endTimeText`). Absent for every ordinary file. Added by W1a.
   */
  exact?: { times: Map<number, string>; end?: string };
}

// ---------------------------------------------------------------------------------------------------------------------
// Analog model

export type TraceRole = "v" | "i" | "mag" | "phase" | "db" | "other" | "derived";

export interface AnalogTrace {
  name: string;
  unit: string;
  /** `derived`: computed from `expr`, never probed. */
  role: TraceRole;
  /** One value per sample of `AnalogModel.x`. NaN is a gap: the file held a cell that is not a finite number (W1b). */
  y: Float64Array;
  expr?: string;
  /** Number of NaN gaps in `y`; absent or 0 when the trace is complete. Added by W1b. */
  gaps?: number;
}

/** The kind of sweep, from the name of the x column: `time` tran, `frequency_hz` ac, `sweep_V` / `sweep_A` dc. Added by W1b. */
export type Analysis = "tran" | "ac" | "dc" | "other";

/** What stimulates an AC run, for the dB label: `dB re 1 V/V`, `dB ohm` or plain `dB` (3.2). Added by W1b. */
export type Stimulus = "voltage" | "current" | "unknown";

export interface AnalogModel {
  kind: "analog";
  /**
   * The x column. Never contains NaN or an infinity. A duplicated x is a vertical step; a backward x was clamped
   * (issue `x-order`); a column that runs downwards as a whole (a sweep from 1.8 V to 0) is kept as it is.
   */
  x: Float64Array;
  xAxis: { name: string; unit: string };
  traces: AnalogTrace[];
  issues: Issue[];
  issuesCounted: number;
  run?: { label: string; corner?: { process: string; tempC: number; volt: number } };
  /** `bytes` read, `changes` = rows kept (samples per trace), `modelBytes` = 8 B x rows x (traces + 1) (B6a). */
  stats: ModelStats;
  /** Added by W1b (all optional so that earlier readers keep compiling). */
  analysis?: Analysis;
  stimulus?: Stimulus;
  /** True when x decreases as a whole (majority of its steps): it is shown as it is, never clamped. */
  xDescending?: boolean;
}

export type WaveModel = DigitalModel | AnalogModel;

// ---------------------------------------------------------------------------------------------------------------------
// Sources, focus and errors

export type WaveFormat = "auto" | "vcd" | "csv";

/** What a host passes as `src`: a URL served by the service, no text fetched by the host (OutputViewer, Explorer). */
export interface WaveSourceRef {
  url: string;
  name: string;
  /** Identity of the file inside the project; the view file name and the session memory derive from it. */
  key: string;
  /** The key the file's view had before (see `PersistOptions.formerKey`). */
  formerKey?: string;
  format?: WaveFormat;
}

/** The compatibility prop `source: string`: the text is encoded and transferred, never cloned. */
export interface WaveTextSource {
  text: string;
  name: string;
  key: string;
  format?: WaveFormat;
}

export type WaveInput = WaveSourceRef | WaveTextSource;

/** `time` of a focus request: decimal text (exact above 2^53); without a unit it is in timescale ticks; "end" allowed. */
export type WaveTime = { value: string; unit?: TimeUnit };

/** INT-02: the host asks the viewer to show a failure. The same `id` again does nothing; a new `id` replaces it. */
export interface WaveFocusRequest {
  id: string;
  time: WaveTime | "end";
  /** The time window to show; default five clock periods each side, else 5 % of the trace each side. */
  window?: { from: WaveTime; to: WaveTime };
  /** Label of the flag marker. */
  flag?: string;
  /** Paths of the rows of the `Failure at <time>` group; the default rows when empty. */
  rows?: string[];
  /** Banner text, shown until dismissed. */
  banner?: string;
}

/** Typed failures of the parsers and the engine; a parser never throws across the worker boundary. */
export type ErrorCode =
  | "not-a-vcd" | "not-analog" | "too-large" | "memory-budget" | "token-too-long" | "internal"
  | "network" | "http" | "worker" | "alloc";

/** Why a load stopped before it finished: Limit states M1 to M6. */
export type LimitReason = "model-budget" | "too-many-signals" | "file-too-large" | "rows" | "columns";

/** The limit table of PRF-09; the values live in parse/limits.ts (W1a), the shape here. */
export interface WaveLimits {
  maxSignals: number;
  maxScopeDepth: number;
  maxNameLength: number;
  maxVectorWidth: number;
  maxTokenBytes: number;
  maxIssues: number;
  maxFileBytes: number;
  maxStringTableBytes: number;
  maxAnalogRows: number;
  maxAnalogColumns: number;
  maxViewBytes: number;
  maxViewRows: number;
  maxViewMarkers: number;
  maxViewString: number;
}

// ---------------------------------------------------------------------------------------------------------------------
// Parser contract (parse/vcd.ts is W1a's; the interface is frozen here)

/** Header facts available as soon as `$enddefinitions` is read (the signal tree can show before any value). */
export interface ParsedHeader {
  producer?: string;
  timescale: TimeScale;
  packed: PackedHeader;
  /** Declared `$var` count (aliases included) and how many of them share a store with an earlier one. */
  declared: number;
  aliases: number;
}

export interface ParseProgress {
  bytes: number;
  changes: number;
  endTime: number;
  /** Projected final model size, from the header widths at 5 % and 10 % of the bytes and the bytes so far. */
  projectedModelBytes: number;
}

export interface ParseError {
  code: ErrorCode;
  message: string;
}

export interface LimitInfo {
  reason: LimitReason;
  projected: number;
  budget: number;
}

export interface VcdParserOptions {
  /** Hard ceiling of the model plus builder growth; reaching it pauses with a limit, then `memory-budget`. */
  maxModelBytes: number;
  limits: WaveLimits;
  /** Hierarchical paths (or keys) to keep; the chunk size and the subset never change the kept signals' result. */
  subset?: string[];
  /** Total size when known (Content-Length), for the projection. */
  totalBytes?: number;
  onHeader?: (header: ParsedHeader) => void;
  onProgress?: (progress: ParseProgress) => void;
}

/** What `push` reports: the parser never throws; after `limit` or `error` further chunks are ignored. */
export type ParserStatus =
  | { state: "ok" }
  | { state: "limit"; limit: LimitInfo }
  | { state: "error"; error: ParseError };

export type ParseOutcome =
  | { ok: true; model: DigitalModel }
  | { ok: false; error: ParseError; /** What was parsed before the error, when anything usable exists. */ partial?: DigitalModel };

/** `createVcdParser(options)` in parse/vcd.ts returns this: chunk safe (1 MiB, 7 B or 1 B chunks give one result). */
export interface VcdParser {
  push(chunk: Uint8Array): ParserStatus;
  finish(): ParseOutcome;
}

// ---------------------------------------------------------------------------------------------------------------------
// CSV parser contract (parse/csv.ts is W1b's). Same shape as the VCD parser: chunk safe, never throws.

/** Header facts available as soon as the header row is read (the trace list can show before any sample). */
export interface CsvHeader {
  columns: number;
  xAxis: { name: string; unit: string };
  analysis: Analysis;
  traces: { name: string; unit: string; role: TraceRole }[];
}

export interface CsvParserOptions {
  /** Hard ceiling of the typed columns (the builder holds the same bytes again until `finish`); over it: limit, `memory-budget`. */
  maxModelBytes: number;
  limits: WaveLimits;
  /** Total size when known (Content-Length), for the projection. */
  totalBytes?: number;
  /** The AC stimulus when the host knows it (the analysis record names the source); default `unknown`. */
  stimulus?: Stimulus;
  run?: AnalogModel["run"];
  onHeader?: (header: CsvHeader) => void;
  /** `changes` counts rows, `endTime` is the last x. */
  onProgress?: (progress: ParseProgress) => void;
}

export type AnalogParseOutcome =
  | { ok: true; model: AnalogModel }
  | { ok: false; error: ParseError; /** What was parsed before the error, when anything usable exists. */ partial?: AnalogModel };

/** `createCsvParser(options)` in parse/csv.ts returns this: 1 MiB, 7 B and 1 B chunks give one result. */
export interface CsvParser {
  push(chunk: Uint8Array): ParserStatus;
  finish(): AnalogParseOutcome;
}

// ---------------------------------------------------------------------------------------------------------------------
// Persisted view state (PER-01, 5.7). JSON only; version 1.

export const VIEW_FORMAT = "wafersmith.waveform-view";
export const VIEW_VERSION = 1;

export type Radix = "hex" | "udec" | "sdec" | "bin" | "oct" | "ascii" | "names";

/** A signal row. `names` (FMT-05, value to name, keys in decimal) is reserved in version 1 so no migration is needed. */
export interface ViewSignalRow {
  type: "signal";
  /** Hierarchical path without range; per-bit rows use `key` to stay distinct. */
  path: string;
  key?: string;
  radix?: Radix;
  /** Index 1 to 8 into the trace palette. */
  color?: number;
  expanded?: boolean;
  names?: Record<string, string>;
  /** A bus drawn as a curve instead of numbers: held values as steps, or a straight line from change to change. */
  curve?: "steps" | "line";
  /** For the curve: the highest bit is a sign. Numbers keep it, unused, for the time the bus is a curve again. */
  signed?: boolean;
  /** For the curve: the height of the row in px. Kept like `signed`. */
  height?: number;
  /** Runtime only (W4), never saved: how many bit rows an expanded bus shows, at most 64. */
  bits?: number;
  /** Runtime only (W4): a derived row that shows one bit of the bus row with this key. */
  bitOf?: string;
  /** Runtime only (W4): the bit that row shows, 0 for the least significant. */
  bit?: number;
}

export interface ViewGroupRow {
  type: "group";
  name: string;
  collapsed: boolean;
  color?: number;
  rows: ViewRow[];
}

export interface ViewDividerRow {
  type: "divider";
  label: string;
}

export type ViewRow = ViewSignalRow | ViewGroupRow | ViewDividerRow;

export interface ViewCursors {
  /** Decimal text in timescale ticks (digital) or x units (analog); null = not placed. */
  a: string | null;
  b: string | null;
  active: "a" | "b";
  snap: boolean;
}

export interface ViewMarker {
  name: string;
  time: string;
}

/** Analog lane (AXS-02), reserved from version 1. */
export interface ViewLane {
  id: string;
  unit: string;
  /** Trace names on this lane. */
  traces: string[];
  scale: "lin" | "log" | "db";
  /** Typed or locked range; null = autoscale. */
  range: [number, number] | null;
  lock: boolean;
  /** Logic row (AXS-12), late. */
  logic: boolean;
  /** `Plot |y|` (AXS-04, W5a): the lane draws the magnitude of its values. */
  abs?: boolean;
}

export interface ViewRuns {
  files: { key: string; visible: boolean; label?: string }[];
  /** `auto`: by trace when two or more traces are visible, else by run (AXS-09). */
  colourBy: "auto" | "run" | "corner" | "trace";
}

export interface ViewThreshold {
  trace: string;
  value: number;
  name?: string;
}

/** A computed trace (MTH-01): the text only, never results. Reserved from version 1. */
export interface ViewExpr {
  name: string;
  expr: string;
}

export interface ViewMeasure {
  kind: string;
  trace?: string;
  from?: string;
  to?: string;
  args?: Record<string, string | number | boolean>;
}

/**
 * Everything a saved view, session memory, `getState()` and `setState()` hold. Rules (5.7): every time is a decimal
 * string; every number is finite; strings are at most 512 characters; unknown fields are dropped; a `version` above
 * the reader's opens the default view and never overwrites the file. `fingerprint` is the first 8 hex characters of the
 * SHA-256 of the sorted signal paths (digital) or trace names (analog) joined with the x-axis name and timescale.
 */
export interface WaveViewState {
  format: typeof VIEW_FORMAT;
  version: typeof VIEW_VERSION;
  kind: "digital" | "analog";
  key: string;
  timescale: string;
  fingerprint: string;
  /** Digital rows; empty for an analog view. */
  rows: ViewRow[];
  viewport: { from: string; to: string };
  cursors: ViewCursors;
  markers: ViewMarker[];
  layout: { nameWidth: number; valueWidth: number };
  /** Paths chosen for a large file; derived from the saved rows, so reopening does not ask again. */
  subset?: string[];
  /** Analog. */
  lanes?: ViewLane[];
  hidden?: string[];
  xScale?: "lin" | "log";
  runs?: ViewRuns;
  thresholds?: ViewThreshold[];
  exprs?: ViewExpr[];
  measures?: ViewMeasure[];
}
