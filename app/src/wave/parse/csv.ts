/**
 * Typed streaming CSV parser for analog results (docs/WAVEFORM_V2.md 3.2, 5.12). The first column is x, every other
 * column a trace; the result is one `Float64Array` per column (8 B per sample and trace, B6a) and the parser is chunk
 * safe like the VCD parser: 1 MiB, 7 B and 1 B chunks give one result, and nothing is ever thrown to the caller.
 *
 * Reading rules (each one is pinned by a test in `__tests__/parse-csv.test.ts`):
 *  - The header row is required. Names may be quoted (`"v(a,b)"`, `""` is one quote); a UTF-8 byte order mark, CRLF
 *    and a trailing comma are read. The separator is the comma, else the semicolon, else the tab, taken from the header.
 *  - A row whose cell count differs from the header is skipped and counted (`skipped-row`); one extra EMPTY cell (a
 *    trailing comma on the data rows only) is tolerated. A row whose x is not a finite number is skipped too.
 *  - A non-finite trace cell (nan, inf, empty, text) becomes a GAP: NaN at that sample, counted (`non-finite`). The
 *    ngspice adapter already drops such rows; a CSV from another producer keeps the row.
 *  - A duplicate x is kept (a vertical step). A backward x is clamped to its predecessor and counted (`x-order`). A
 *    column that runs downwards as a whole (most steps negative, a sweep from 1.8 V to 0) is kept as it is.
 *  - A column without one number (a text column, the empty column of a trailing comma) is left out; the empty trailing
 *    column is dropped silently, the others with a `skipped-column` issue.
 *  - A header and no rows is a model with no samples (state E4); no usable numeric column is the error `not-analog` (R2).
 *
 * Numbers: a plain decimal of at most 15 significant digits with a decimal exponent between -22 and 22 is read exactly
 * (one correctly rounded multiplication or division, the same double `Number(text)` gives); every other cell takes the
 * slow path through `Number`. Cells are never turned into strings on the fast path.
 */
import { inferAxis, inferTrace } from "../model/analog";
import type {
  AnalogModel, AnalogParseOutcome, AnalogTrace, CsvHeader, CsvParser, CsvParserOptions, Issue, IssueKind, LimitReason, ParseError,
  ParseProgress, ParserStatus,
} from "../model/types";
import { LIMITS } from "./limits";

export type { CsvHeader, CsvParser, CsvParserOptions } from "../model/types";

/** The parser plus what a test needs to see. */
export interface CsvParserHandle extends CsvParser {
  /** The largest buffer the parser held for a line cut by a chunk boundary (bounded by `limits.maxTokenBytes`). */
  peakBufferBytes(): number;
}

const OK: ParserStatus = { state: "ok" };
const P10 = new Float64Array(23);
for (let k = 0; k <= 22; k++) P10[k] = Math.pow(10, k);
const PROGRESS_STEP = 1 << 19;
/** Cells per page set (all columns together), about 2 MiB. */
const PAGE_CELLS = 262144;
const HEX_OR_BINARY = /^[+-]?0[xXbBoO]/;

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

/** End of the cell the last `fastNumber` or `slowCell` read: the delimiter or the end of the line; -1 after a miss. */
let cellEnd = 0;

/**
 * The fast path. Reads `[sign] digits [. digits] [e [sign] digits]` between blanks up to a delimiter or the line end.
 * It answers NaN with `cellEnd = -1` for anything else, and for a number it cannot read exactly.
 */
function fastNumber(buf: Uint8Array, start: number, end: number, delim: number): number {
  let i = start;
  while (i < end && (buf[i] === 32 || (buf[i] === 9 && delim !== 9))) i++;
  let neg = false;
  let c = i < end ? buf[i]! : 0;
  if (c === 45) { neg = true; c = ++i < end ? buf[i]! : 0; } else if (c === 43) c = ++i < end ? buf[i]! : 0;
  let mant = 0;
  let digits = 0;
  let frac = 0;
  let any = 0;
  let dot = false;
  for (;;) {
    if (c >= 48 && c <= 57) {
      any = 1;
      const d = c - 48;
      if (mant !== 0 || d !== 0) {
        if (++digits > 15) { cellEnd = -1; return NaN; }
        mant = mant * 10 + d;
      }
      if (dot) frac++;
    } else if (c === 46 && !dot) dot = true;
    else break;
    c = ++i < end ? buf[i]! : 0;
  }
  if (any === 0) { cellEnd = -1; return NaN; }
  let exp = 0;
  if (c === 101 || c === 69) {
    c = ++i < end ? buf[i]! : 0;
    let negExp = false;
    if (c === 45) { negExp = true; c = ++i < end ? buf[i]! : 0; } else if (c === 43) c = ++i < end ? buf[i]! : 0;
    if (!(c >= 48 && c <= 57)) { cellEnd = -1; return NaN; }
    while (c >= 48 && c <= 57) {
      exp = exp * 10 + (c - 48);
      if (exp > 9999) { cellEnd = -1; return NaN; }
      c = ++i < end ? buf[i]! : 0;
    }
    if (negExp) exp = -exp;
  }
  while (i < end && (buf[i] === 32 || (buf[i] === 9 && delim !== 9))) i++;
  if (i < end && buf[i] !== delim) { cellEnd = -1; return NaN; }
  cellEnd = i;
  if (mant === 0) return neg ? -0 : 0;
  const e10 = exp - frac;
  let value: number;
  if (e10 === 0) value = mant;
  else if (e10 > 0) {
    if (e10 > 22) { cellEnd = -1; return NaN; }
    value = mant * P10[e10]!;
  } else {
    if (e10 < -22) { cellEnd = -1; return NaN; }
    value = mant / P10[-e10]!;
  }
  return neg ? -value : value;
}

function latin1(buf: Uint8Array, start: number, end: number): string {
  let text = "";
  for (let i = start; i < end; i++) text += String.fromCharCode(buf[i]!);
  return text;
}

/** The slow path: quoted cells, text, empty cells, long numbers. Returns NaN for anything that is not a finite number. */
function slowCell(buf: Uint8Array, start: number, end: number, delim: number): number {
  let i = start;
  while (i < end && (buf[i] === 32 || (buf[i] === 9 && delim !== 9))) i++;
  let text: string;
  if (i < end && buf[i] === 34) {
    i++;
    let from = i;
    let out = "";
    for (;;) {
      if (i >= end) { out += latin1(buf, from, i); break; }
      if (buf[i] === 34) {
        if (i + 1 < end && buf[i + 1] === 34) { out += latin1(buf, from, i + 1); i += 2; from = i; continue; }
        out += latin1(buf, from, i);
        i++;
        break;
      }
      i++;
    }
    while (i < end && buf[i] !== delim) i++;
    text = out;
  } else {
    const from = i;
    while (i < end && buf[i] !== delim) i++;
    text = i - from > 4096 ? "x" : latin1(buf, from, i);
  }
  cellEnd = i;
  text = text.trim();
  if (text === "" || HEX_OR_BINARY.test(text)) return NaN;
  const value = Number(text);
  return value - value === 0 ? value : NaN;
}

/** Splits a header line into names: quotes, `""` escapes, trimmed. */
function splitHeader(line: string, delim: string): string[] {
  const names: string[] = [];
  let cell = "";
  let quoted = false;
  let wasQuoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell.trim() === "") { quoted = true; wasQuoted = true; cell = ""; }
    else if (ch === delim) { names.push(wasQuoted ? cell : cell.trim()); cell = ""; wasQuoted = false; }
    else cell += ch;
  }
  names.push(wasQuoted ? cell : cell.trim());
  return names.map((name) => name.trim());
}

function chooseDelimiter(line: string): string {
  const counts = new Map<string, number>([[",", 0], [";", 0], ["\t", 0]]);
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && counts.has(ch)) counts.set(ch, counts.get(ch)! + 1);
  }
  if (counts.get(",")! > 0) return ",";
  if (counts.get(";")! > 0) return ";";
  return counts.get("\t")! > 0 ? "\t" : ",";
}

const decoder = new TextDecoder("utf-8");

class CsvParserImpl implements CsvParserHandle {
  private status: ParserStatus = OK;
  private halted = false;
  private outcome: AnalogParseOutcome | null = null;
  private built: AnalogModel | null = null;
  private readonly maxModelBytes: number;
  private readonly limits: CsvParserOptions["limits"];
  private readonly totalBytes: number | undefined;
  private readonly options: CsvParserOptions;
  private bytes = 0;
  private startMs = -1;
  private lastProgress = 0;
  private line = 0;
  private first = true;
  private lineBuf = new Uint8Array(512);
  private lineLen = 0;
  private peak = 0;

  private names: string[] | null = null;
  private delim = 44;
  private columns = 0;
  private usable = true;

  private pageRows = 0;
  private cols: Float64Array[] = [];
  private lineNos: Uint32Array | null = null;
  private colPages: Float64Array[][] = [];
  private linePages: Uint32Array[] = [];
  private pageRow = 0;
  private pageBytes = 0;
  private rows = 0;
  private dataLines = 0;
  private lastX = 0;
  private issues: Issue[] = [];
  private issuesCounted = 0;

  constructor(options: CsvParserOptions) {
    this.options = options;
    this.maxModelBytes = options.maxModelBytes;
    this.limits = options.limits;
    this.totalBytes = options.totalBytes;
  }

  peakBufferBytes(): number {
    return this.peak;
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Status

  private setError(code: ParseError["code"], message: string): void {
    if (this.halted) return;
    this.status = { state: "error", error: { code, message } };
    this.halted = true;
  }

  private setLimit(reason: LimitReason, projected: number, budget: number): void {
    if (this.halted) return;
    this.status = { state: "limit", limit: { reason, projected, budget } };
    this.halted = true;
  }

  private fail(error: unknown): ParserStatus {
    const alloc = error instanceof RangeError;
    this.setError(alloc ? "alloc" : "internal", alloc ? "Not enough memory to hold the file" : error instanceof Error ? error.message : "The parser failed");
    return this.status;
  }

  private issue(kind: IssueKind, line: number | null, message: string): void {
    this.issuesCounted++;
    if (this.issues.length < this.limits.maxIssues) this.issues.push({ kind, line, message });
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Input

  push(chunk: Uint8Array): ParserStatus {
    try {
      return this.pushChunk(chunk);
    } catch (error) {
      return this.fail(error);
    }
  }

  private pushChunk(chunk: Uint8Array): ParserStatus {
    if (this.halted || this.outcome) return this.status;
    const n = chunk.length;
    if (this.startMs < 0) {
      this.startMs = nowMs();
      if (this.totalBytes !== undefined && this.totalBytes > this.limits.maxFileBytes) {
        this.setLimit("file-too-large", this.totalBytes, this.limits.maxFileBytes);
        return this.status;
      }
    }
    if (n === 0) return this.status;
    if (this.bytes + n > this.limits.maxFileBytes) {
      this.setLimit("file-too-large", this.totalBytes ?? this.bytes + n, this.limits.maxFileBytes);
      return this.status;
    }
    this.bytes += n;
    let i = 0;
    if (this.lineLen > 0) {
      const nl = chunk.indexOf(10);
      if (nl < 0) { this.append(chunk, 0, n); return this.status; }
      this.append(chunk, 0, nl);
      if (this.halted) return this.status;
      const len = this.lineLen;
      this.lineLen = 0;
      this.takeLine(this.lineBuf, 0, len);
      i = nl + 1;
    }
    while (i < n && !this.halted) {
      const nl = chunk.indexOf(10, i);
      if (nl < 0) { this.append(chunk, i, n); break; }
      this.takeLine(chunk, i, nl);
      i = nl + 1;
    }
    if (!this.halted && this.options.onProgress && this.bytes - this.lastProgress >= PROGRESS_STEP) this.report();
    return this.status;
  }

  private report(): void {
    this.lastProgress = this.bytes;
    const model = this.pageBytes;
    const progress: ParseProgress = {
      bytes: this.bytes,
      changes: this.rows,
      endTime: this.lastX,
      projectedModelBytes: this.totalBytes !== undefined && this.bytes > 0 ? Math.round(model * (this.totalBytes / this.bytes)) : model,
    };
    this.options.onProgress!(progress);
  }

  /** Appends the start of a line cut by the end of a chunk. */
  private append(chunk: Uint8Array, from: number, to: number): void {
    const add = to - from;
    if (add <= 0) return;
    const need = this.lineLen + add;
    if (need > this.limits.maxTokenBytes) {
      this.setError("token-too-long", "A line of the file is longer than the limit");
      return;
    }
    if (need > this.lineBuf.length) {
      const grown = new Uint8Array(Math.min(this.limits.maxTokenBytes, Math.max(need, this.lineBuf.length * 2)));
      grown.set(this.lineBuf.subarray(0, this.lineLen));
      this.lineBuf = grown;
    }
    this.lineBuf.set(chunk.subarray(from, to), this.lineLen);
    this.lineLen = need;
    if (need > this.peak) this.peak = need;
  }

  private takeLine(buf: Uint8Array, start: number, endRaw: number): void {
    this.line++;
    let s = start;
    let e = endRaw;
    if (this.first) {
      this.first = false;
      if (e - s >= 3 && buf[s] === 0xef && buf[s + 1] === 0xbb && buf[s + 2] === 0xbf) s += 3;
    }
    if (e > s && buf[e - 1] === 13) e--;
    let k = s;
    while (k < e && (buf[k] === 32 || buf[k] === 9)) k++;
    if (k === e) return;
    if (this.names === null) { this.headerLine(buf, s, e); return; }
    if (!this.usable) return;
    this.dataLines++;
    this.dataLine(buf, s, e);
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Header

  private headerLine(buf: Uint8Array, s: number, e: number): void {
    const text = decoder.decode(buf.subarray(s, e));
    const delim = chooseDelimiter(text);
    this.delim = delim.charCodeAt(0);
    const names = splitHeader(text, delim);
    this.names = names;
    this.columns = names.length;
    if (names.length > this.limits.maxAnalogColumns) {
      this.setLimit("columns", names.length, this.limits.maxAnalogColumns);
      return;
    }
    if (names.length < 2) { this.usable = false; return; }
    this.pageRows = Math.max(64, Math.min(16384, Math.floor(PAGE_CELLS / names.length)));
    if (this.options.onHeader) {
      const axis = inferAxis(names[0]!);
      const header: CsvHeader = {
        columns: names.length,
        xAxis: { name: names[0]!, unit: axis.unit },
        analysis: axis.analysis,
        traces: names.slice(1).filter((name, index, all) => name !== "" || index < all.length - 1).map((name) => ({ name, ...inferTrace(name) })),
      };
      this.options.onHeader(header);
    }
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Rows

  private newPage(): void {
    const bytes = this.pageRows * this.columns * 8;
    if (this.pageBytes + bytes > this.maxModelBytes) {
      this.setLimit("model-budget", this.pageBytes + bytes, this.maxModelBytes);
      return;
    }
    const cols: Float64Array[] = [];
    for (let c = 0; c < this.columns; c++) {
      const column = new Float64Array(this.pageRows);
      cols.push(column);
      (this.colPages[c] ??= []).push(column);
    }
    this.cols = cols;
    this.lineNos = new Uint32Array(this.pageRows);
    this.linePages.push(this.lineNos);
    this.pageBytes += bytes;
    this.pageRow = 0;
  }

  private dataLine(buf: Uint8Array, s: number, e: number): void {
    if (this.rows >= this.limits.maxAnalogRows) {
      this.setLimit("rows", this.rows + 1, this.limits.maxAnalogRows);
      return;
    }
    if (this.lineNos === null || this.pageRow === this.pageRows) {
      this.newPage();
      if (this.halted) return;
    }
    const cols = this.cols;
    const C = this.columns;
    const off = this.pageRow;
    const delim = this.delim;
    let i = s;
    let c = 0;
    let trailingEmpty = false;
    for (;;) {
      let value = fastNumber(buf, i, e, delim);
      if (cellEnd < 0) value = slowCell(buf, i, e, delim);
      if (value - value !== 0) value = NaN;
      if (c < C) cols[c]![off] = value;
      c++;
      i = cellEnd;
      if (i >= e) break;
      i++;
      if (i >= e) trailingEmpty = true;
    }
    const x = cols[0]![off]!;
    if (x !== x) {
      this.issue("skipped-row", this.line, c === C || (c === C + 1 && trailingEmpty) ? "The x value of a row is not a number: the row was skipped" : "A row has the wrong number of cells: it was skipped");
      return;
    }
    if (c !== C && !(c === C + 1 && trailingEmpty)) {
      this.issue("skipped-row", this.line, `A row has ${c} cells where the header has ${C}: it was skipped`);
      return;
    }
    this.lineNos![off] = this.line;
    this.pageRow = off + 1;
    this.rows++;
    this.lastX = x;
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Result

  finish(): AnalogParseOutcome {
    if (this.outcome) return this.outcome;
    try {
      if (!this.halted && this.lineLen > 0) {
        const len = this.lineLen;
        this.lineLen = 0;
        this.takeLine(this.lineBuf, 0, len);
      }
      this.outcome = this.buildOutcome();
    } catch (error) {
      this.outcome = { ok: false, error: { code: error instanceof RangeError ? "alloc" : "internal", message: error instanceof Error ? error.message : "The parser failed" } };
    }
    return this.outcome;
  }

  private buildOutcome(): AnalogParseOutcome {
    const status = this.status;
    if (status.state === "error") return { ok: false, error: status.error, partial: this.rows > 0 ? this.model() : undefined };
    if (status.state === "limit") {
      const reason = status.limit.reason;
      const error: ParseError = reason === "model-budget"
        ? { code: "memory-budget", message: "The memory limit was reached while loading" }
        : { code: "too-large", message: reason === "rows" ? "The file has too many rows" : reason === "columns" ? "The file has too many columns" : "The file is too large" };
      return { ok: false, error, partial: this.rows > 0 && (reason === "model-budget" || reason === "rows") ? this.model() : undefined };
    }
    if (this.names === null) return { ok: false, error: { code: "not-analog", message: "The file has no header row" } };
    if (!this.usable) return { ok: false, error: { code: "not-analog", message: "The file needs an x column and at least one trace column" } };
    if (this.rows === 0 && this.dataLines > 0) return { ok: false, error: { code: "not-analog", message: "The file has no numeric column" } };
    const model = this.model();
    if (model.traces.length === 0 && this.rows > 0) return { ok: false, error: { code: "not-analog", message: "No trace column holds a number" } };
    return { ok: true, model };
  }

  /** Copies column `c` out of its pages (and frees them as it goes); returns the number of NaN cells. */
  private column(c: number, out: Float64Array): number {
    const pages = this.colPages[c] ?? [];
    let gaps = 0;
    for (let p = 0; p < pages.length; p++) {
      const at = p * this.pageRows;
      const n = Math.min(this.pageRows, this.rows - at);
      if (n <= 0) break;
      const page = pages[p]!;
      out.set(n === page.length ? page : page.subarray(0, n), at);
      for (let k = 0; k < n; k++) if (page[k] !== page[k]) gaps++;
    }
    this.colPages[c] = [];
    return gaps;
  }

  private model(): AnalogModel {
    if (this.built) return this.built;
    const names = this.names ?? ["x"];
    const rows = this.rows;
    const C = this.columns;
    const x = new Float64Array(rows);
    if (C > 0) this.column(0, x);
    // Direction and backward steps. The majority decides: a sweep run downwards is not an error.
    let up = 0;
    let down = 0;
    for (let k = 1; k < rows; k++) {
      const d = x[k]! - x[k - 1]!;
      if (d > 0) up++; else if (d < 0) down++;
    }
    const descending = down > up;
    for (let k = 1; k < rows; k++) {
      if (descending ? x[k]! > x[k - 1]! : x[k]! < x[k - 1]!) {
        x[k] = x[k - 1]!;
        const line = this.linePages[(k / this.pageRows) | 0]![k % this.pageRows]!;
        this.issue("x-order", line, "x went backwards: it was set to the previous value");
      }
    }
    const used = new Set<string>();
    const traces: AnalogTrace[] = [];
    const gapAt: { row: number; col: number; name: string }[] = [];
    for (let c = 1; c < C; c++) {
      const y = new Float64Array(rows);
      const gaps = this.column(c, y);
      const raw = names[c] ?? "";
      if (rows > 0 && gaps === rows) {
        if (raw !== "") this.issue("skipped-column", 1, `The column ${raw} holds no number and was left out`);
        continue;
      }
      let name = raw !== "" ? raw : `column ${c + 1}`;
      if (used.has(name)) { let n = 2; while (used.has(`${name} (${n})`)) n++; name = `${name} (${n})`; }
      used.add(name);
      const info = inferTrace(raw);
      const trace: AnalogTrace = { name, unit: info.unit, role: info.role, y };
      if (gaps > 0) {
        trace.gaps = gaps;
        this.issuesCounted += gaps;
        for (let k = 0, found = 0; k < rows && found < this.limits.maxIssues; k++) if (y[k] !== y[k]) { gapAt.push({ row: k, col: c, name }); found++; }
      }
      traces.push(trace);
    }
    // Gaps are reported here, not while reading: a column that is left out must not leave issues behind. File order.
    gapAt.sort((a, b) => a.row - b.row || a.col - b.col);
    for (const gap of gapAt) {
      if (this.issues.length >= this.limits.maxIssues) break;
      this.issues.push({ kind: "non-finite", line: this.linePages[(gap.row / this.pageRows) | 0]![gap.row % this.pageRows]!, message: `${gap.name} is not a number here: the sample is a gap` });
    }
    this.issues.sort((a, b) => (a.line ?? 1e15) - (b.line ?? 1e15));
    const axisName = names[0] ?? "x";
    const axis = inferAxis(axisName);
    const model: AnalogModel = {
      kind: "analog",
      x,
      xAxis: { name: axisName, unit: axis.unit },
      traces,
      issues: this.issues,
      issuesCounted: this.issuesCounted,
      stats: { bytes: this.bytes, changes: rows, modelBytes: x.byteLength + traces.reduce((sum, trace) => sum + trace.y.byteLength, 0), loadMs: this.startMs < 0 ? 0 : nowMs() - this.startMs },
      analysis: axis.analysis,
    };
    if (axis.analysis === "ac") model.stimulus = this.options.stimulus ?? "unknown";
    if (descending) model.xDescending = true;
    if (this.options.run) model.run = this.options.run;
    this.built = model;
    return model;
  }
}

export function createCsvParser(options: CsvParserOptions): CsvParserHandle {
  return new CsvParserImpl(options);
}

/** Parses a whole source in chunks of `chunkBytes` (default 1 MiB). A convenience for tests, compat and small files. */
export function parseCsvBytes(bytes: Uint8Array, options: Partial<CsvParserOptions> = {}, chunkBytes = 1 << 20): AnalogParseOutcome {
  const parser = createCsvParser({ maxModelBytes: Number.MAX_SAFE_INTEGER, limits: LIMITS, ...options });
  for (let at = 0; at < bytes.length; at += chunkBytes) {
    const status = parser.push(bytes.subarray(at, Math.min(bytes.length, at + chunkBytes)));
    if (status.state !== "ok") break;
  }
  return parser.finish();
}
