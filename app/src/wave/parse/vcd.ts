/**
 * The streaming VCD parser (docs/WAVEFORM_V2.md 5.2, 5.9, 5.12; budgets B3, B4, B6; limits PRF-09).
 *
 * `createVcdParser(options)` returns `{ push(chunk), finish() }`. The parser is
 *   - chunk safe: a token cut by a chunk boundary is carried, so 1 MiB, 7 byte and 1 byte chunks give one result;
 *   - total: any byte sequence ends in a model (plus issues) or a typed error, nothing is thrown to the caller;
 *   - linear: every byte is looked at once, tokens are bounded by `limits.maxTokenBytes`, and a hostile input costs at most
 *     a few state transitions per byte;
 *   - token based, not line based: a command runs to `$end` whatever the lines, a record may be split over lines.
 *
 * `manifest.json` of `__fixtures__/vcd/` is the authority for what it accepts; 5.9 lists the rules it encodes. Decisions
 * the manifest leaves open are written next to the code that takes them.
 *
 * Timestamps: a step exists only if a change follows it. A timestamp that goes backwards is clamped to the previous one
 * and counted (`time-order`). Times above 2^53 are read exactly through `BigInt(...)` (never a literal: the safari13
 * target rejects it) and flagged `inexact-time`; the model keeps the nearest double (nudged up where two exact times
 * would share one) and the exact decimal text in `DigitalModel.exact`.
 *
 * A record that repeats the signal's current value (`$dumpall`, the same value again) is not stored: it is no change, no
 * tick and no navigation stop (5.9). The manifest lists every record in file order, so its tests remove such repeats
 * from the expectation by the same rule. Events are occurrences and are always stored.
 */
import {
  HEADER_FLAG,
  type DigitalModel, type Issue, type IssueKind, type LimitReason, type PackedHeader, type ParseOutcome, type ParserStatus,
  type Store, type TimeScale, type VcdParser, type VcdParserOptions, type WaveLimits,
} from "../model/types";
import {
  NO_STORE, OTHER_SCOPE_KIND, OTHER_VAR_TYPE, PackedHeaderBuilder, SCOPE_KIND_INDEX, VAR_TYPE_INDEX,
} from "../model/packed";
import { StoreBuilder } from "../model/store";
import { TICKS, nextDouble, parseTimescale } from "../model/time";
import { LIMITS } from "./limits";

export type { VcdParser, VcdParserOptions } from "../model/types";

/** The parser plus what a test needs to see. */
export interface VcdParserHandle extends VcdParser {
  /** The largest buffer the parser held for a token cut by a chunk boundary (bounded by `limits.maxTokenBytes`). */
  peakBufferBytes(): number;
  /** Tokens consumed so far: the "step" the fuzz tests count against the input size (at most 10 per input byte). */
  stepCount(): number;
}

// ---------------------------------------------------------------------------------------------------------------------
// Tables

/** 0 token byte, 1 blank (space, tab, CR, VT, FF, NUL), 2 newline. */
const CLS = new Uint8Array(256);
for (const byte of [0, 9, 11, 12, 13, 32]) CLS[byte] = 1;
CLS[10] = 2;

/** Scalar value characters to StateCode: 0 1 x z u w l h - (either case). */
const SC = new Int8Array(256).fill(-1);
([["0", 0], ["1", 1], ["x", 2], ["X", 2], ["z", 3], ["Z", 3], ["u", 4], ["U", 4], ["w", 5], ["W", 5], ["l", 6], ["L", 6], ["h", 7], ["H", 7], ["-", 8]] as const)
  .forEach(([char, code]) => { SC[char.charCodeAt(0)] = code; });

const STATE_CHARS = "01xzuwlh-";
const FAST_IDS = 95 * 95 * 95;
const RANGE = /^\[(-?\d+)(?::(-?\d+))?\]$/;
const BITS = /^[01xzuwlh-]+$/;
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const OK: ParserStatus = { state: "ok" };
const decoder = new TextDecoder("utf-8");
const KINDS = ["bit", "vec", "real", "str", "event"] as const;
const K_BIT = 0, K_VEC = 1, K_REAL = 2, K_STR = 3, K_EVENT = 4;

function decodeBytes(buf: Uint8Array, s: number, e: number): string {
  const length = e - s;
  if (length <= 4) {
    const a = buf[s]!;
    const b = length > 1 ? buf[s + 1]! : 0;
    const c = length > 2 ? buf[s + 2]! : 0;
    const d = length > 3 ? buf[s + 3]! : 0;
    if ((a | b | c | d) < 128) {
      switch (length) {
        case 1: return String.fromCharCode(a);
        case 2: return String.fromCharCode(a, b);
        case 3: return String.fromCharCode(a, b, c);
        case 4: return String.fromCharCode(a, b, c, d);
        default: return "";
      }
    }
  }
  if (e - s <= 24) {
    let ascii = true;
    for (let k = s; k < e; k++) if (buf[k]! > 127) { ascii = false; break; }
    if (ascii) { let text = ""; for (let k = s; k < e; k++) text += String.fromCharCode(buf[k]!); return text; }
  }
  return decoder.decode(buf.subarray(s, e));
}

/** A store without changes. The zero-length arrays are shared by the empty stores of one model. */
function emptyStore(kind: (typeof KINDS)[number], empty: { u8: Uint8Array; u32: Uint32Array; f64: Float64Array }): Store {
  switch (kind) {
    case "bit": return { kind, n: 0, ts: empty.u32, state: empty.u8 };
    case "vec": return { kind, n: 0, ts: empty.u32, words: empty.u32, stride: 1 };
    case "real": return { kind, n: 0, ts: empty.u32, f64: empty.f64 };
    case "str": return { kind, n: 0, ts: empty.u32, words: empty.u32, stride: 1, strings: [] };
    default: return { kind, n: 0, ts: empty.u32 };
  }
}

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
}

/** Numeric key of an id code of 1 to 8 printable characters (base 95, no zero digit, so lengths never collide); -1 otherwise. */
function idKey(id: string): number {
  const n = id.length;
  if (n === 0 || n > 8) return -1;
  let key = 0;
  for (let i = 0; i < n; i++) {
    const c = id.charCodeAt(i);
    if (c < 33 || c > 126) return -1;
    key = key * 95 + (c - 32);
  }
  return key;
}

// ---------------------------------------------------------------------------------------------------------------------

class VcdParserImpl implements VcdParserHandle {
  private readonly limits: WaveLimits;
  private readonly maxModelBytes: number;
  private readonly subset: Set<string> | null;
  private readonly totalBytes: number | undefined;
  private readonly onHeader: VcdParserOptions["onHeader"];
  private readonly onProgress: VcdParserOptions["onProgress"];

  // input
  private bytes = 0;
  private line = 1;
  private tokenLine = 1;
  private tokenEnd = 0;
  private carry = new Uint8Array(256);
  private carryLen = 0;
  private carryLine = 1;
  private peakCarry = 256;
  private bomPos = 0;
  private leading = true;
  private startMs = -1;
  private steps = 0;

  // status
  private status: ParserStatus = OK;
  private halted = false;
  private outcome: ParseOutcome | null = null;
  private final = false;
  private mode: 0 | 1 = 0;
  private headerBytes = 0;
  private checkpoint = 0;

  // header
  private cmd: string | null = null;
  private cmdLine = 1;
  private args: string[] = [];
  private cmdSeen = false;
  private timescale: TimeScale = TICKS;
  private producer: string | undefined;
  private readonly header = new PackedHeaderBuilder();
  private packed: PackedHeader | null = null;
  private scopeStack: number[] = [];
  private scopePaths: string[] = [];
  private extraDepth = 0;
  private declared = 0;
  private aliases = 0;

  // id codes: numeric table for up to three characters, maps for the rest; values are spec index + 2, 1 = skipped, 0 = unknown
  private idTable = new Int32Array(128);
  private idNum = new Map<number, number>();
  private idStr = new Map<string, number>();
  // one spec per distinct id code
  private specKind: number[] = [];
  private specWidth: number[] = [];
  private specEnabled: boolean[] = [];
  private declSpec: number[] = [];
  private specBuilder = new Int32Array(0);
  private storeKind: number[] = [];
  private storeWidth: number[] = [];
  private builders: (StoreBuilder | undefined)[] = [];

  // time
  private times = new Float64Array(1024);
  private nTimes = 0;
  private seenTime = 0;
  private seenBig: bigint | null = null;
  private seenText: string | null = null;
  private pending = true;
  private curIdx = 0;
  private exactTimes: Map<number, string> | null = null;
  private gaps: number[] = [];
  private offFrom: number | null = null;

  // body
  private skip: 0 | 1 | 2 = 0;
  private expect = 0;
  private pendLen = 0;
  private pendWords = 0;
  private pendUnk = false;
  private pendStr = "";
  private pendReal = 0;
  private pendLine = 1;
  private maxStride = 1;
  private maxBits = 32;
  private sw = new Uint32Array(1);
  private su = new Uint32Array(1);
  private sz = new Uint32Array(1);

  // counters
  private changes = 0;
  private repeats = 0;
  private used = 0;
  private modelBytes = 0;
  private stringBytes = 0;
  private issues: Issue[] = [];
  private issuesCounted = 0;

  constructor(options: VcdParserOptions) {
    this.limits = options.limits ?? LIMITS;
    this.maxModelBytes = options.maxModelBytes;
    this.subset = options.subset ? new Set(options.subset) : null;
    this.totalBytes = options.totalBytes;
    this.onHeader = options.onHeader;
    this.onProgress = options.onProgress;
    this.modelBytes = this.times.byteLength;
  }

  peakBufferBytes(): number {
    return this.peakCarry;
  }

  stepCount(): number {
    return this.steps;
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Issues and status

  private issue(kind: IssueKind, line: number | null, message: string): void {
    this.issuesCounted++;
    if (this.issues.length < this.limits.maxIssues) this.issues.push({ kind, line, message });
  }

  private setError(code: "token-too-long" | "not-a-vcd" | "internal" | "alloc", message: string): void {
    this.status = { state: "error", error: { code, message } };
    this.halted = true;
  }

  /** Anything thrown inside the parser or by a host callback becomes a typed error: an allocation failure is `alloc`. */
  private fail(error: unknown): ParserStatus {
    const alloc = error instanceof RangeError;
    this.setError(alloc ? "alloc" : "internal", alloc ? "Not enough memory to hold the file" : error instanceof Error ? error.message : "The parser failed");
    return this.status;
  }

  private setLimit(reason: LimitReason, projected: number, budget: number): void {
    if (this.halted) return;
    this.status = { state: "limit", limit: { reason, projected, budget } };
    this.halted = true;
  }

  private grew(delta: number): void {
    if (delta === 0) return;
    this.modelBytes += delta;
    if (this.modelBytes > this.maxModelBytes) this.setLimit("model-budget", this.modelBytes, this.maxModelBytes);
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
    const base = this.bytes;
    this.bytes += n;
    const maxToken = this.limits.maxTokenBytes;
    let i = 0;
    if (this.leading) {
      // A UTF-8 byte order mark at the very start (it may be split by the chunk boundary) is not part of any token.
      while (i < n && this.leading) {
        const expected = this.bomPos === 0 ? 0xef : this.bomPos === 1 ? 0xbb : 0xbf;
        if (chunk[i] === expected) { this.bomPos++; i++; if (this.bomPos === 3) this.leading = false; } else this.leading = false;
      }
      if (i === n) return this.status;
    }
    if (this.carryLen > 0) {
      let j = i;
      while (j < n && CLS[chunk[j]!] === 0) j++;
      if (this.carryLen + (j - i) > maxToken) { this.tooLong(); return this.status; }
      this.appendCarry(chunk, i, j);
      if (j === n) return this.report();
      const len = this.carryLen;
      this.carryLen = 0;
      this.tokenLine = this.carryLine;
      this.tokenEnd = base + j;
      this.token(this.carry, 0, len);
      if (this.halted) return this.status;
      i = j;
    }
    let line = this.line;
    while (i < n) {
      const cls = CLS[chunk[i]!]!;
      if (cls !== 0) { if (cls === 2) line++; i++; continue; }
      const s = i;
      i++;
      while (i < n && CLS[chunk[i]!] === 0) i++;
      if (i - s > maxToken) { this.line = line; this.tooLong(); return this.status; }
      if (i === n) {
        // The token may continue in the next chunk: keep its bytes.
        this.line = line;
        this.carryLine = line;
        this.appendCarry(chunk, s, n);
        return this.report();
      }
      this.line = line;
      this.tokenLine = line;
      this.tokenEnd = base + i;
      this.token(chunk, s, i);
      if (this.halted) return this.status;
    }
    this.line = line;
    return this.report();
  }

  private tooLong(): void {
    this.setError("token-too-long", `A token is longer than ${this.limits.maxTokenBytes} bytes: this is not a VCD file`);
  }

  private appendCarry(chunk: Uint8Array, from: number, to: number): void {
    const add = to - from;
    if (add === 0) return;
    const need = this.carryLen + add;
    if (need > this.carry.length) {
      const size = Math.max(need, Math.min(this.carry.length * 2, this.limits.maxTokenBytes + 1));
      const next = new Uint8Array(size);
      next.set(this.carry.subarray(0, this.carryLen));
      this.carry = next;
      if (size > this.peakCarry) this.peakCarry = size;
    }
    this.carry.set(chunk.subarray(from, to), this.carryLen);
    this.carryLen = need;
  }

  private report(): ParserStatus {
    if (this.mode === 1 && this.totalBytes && this.totalBytes > 0) this.projectionCheck();
    if (this.onProgress && !this.halted) {
      this.onProgress({ bytes: this.bytes, changes: this.changes, endTime: this.seenTime, projectedModelBytes: this.projected() });
    }
    return this.status;
  }

  /** Model bytes of the whole file from the model bytes of the part read (B6 layout: 4 per change plus payload, 8 per step). */
  private projected(): number {
    const total = this.totalBytes;
    if (this.mode !== 1 || !total) return 0;
    const body = this.bytes - this.headerBytes;
    if (body < 4096 || this.used === 0) return 0;
    const used = this.used + 8 * this.nTimes;
    return Math.round((used / body) * Math.max(0, total - this.headerBytes));
  }

  /** At 5 % and 10 % of the bytes: a projection above the budget pauses the parse with a limit (PRF-05). */
  private projectionCheck(): void {
    const total = this.totalBytes!;
    if (this.checkpoint >= 2) return;
    const need = this.checkpoint === 0 ? 0.05 : 0.1;
    if (this.bytes < total * need) return;
    this.checkpoint++;
    const projected = this.projected();
    if (projected > this.maxModelBytes) this.setLimit("model-budget", projected, this.maxModelBytes);
  }

  private token(buf: Uint8Array, s: number, e: number): void {
    this.steps++;
    if (this.mode === 1) this.bodyToken(buf, s, e);
    else this.headerToken(buf, s, e);
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Header

  private headerToken(buf: Uint8Array, s: number, e: number): void {
    if (e - s === 4 && buf[s] === 36 && buf[s + 1] === 101 && buf[s + 2] === 110 && buf[s + 3] === 100) {
      // "$end" is told from the bytes: the commonest token of a header is never decoded.
      if (this.cmd !== null) this.endCommand();
      return;
    }
    const text = decodeBytes(buf, s, e);
    if (this.cmd === null) {
      if (text.charCodeAt(0) === 36) {
        this.cmd = text;
        this.args.length = 0;
        this.cmdLine = this.tokenLine;
        this.cmdSeen = true;
      } else if (!this.cmdSeen) {
        this.setError("not-a-vcd", "The file does not start with a VCD command");
      } else {
        this.issue("skipped-line", this.tokenLine, "Text outside any command was skipped in the header");
      }
      return;
    }
    this.args.push(text);
  }

  private endCommand(): void {
    const cmd = this.cmd!;
    const args = this.args;
    this.cmd = null;
    switch (cmd) {
      case "$timescale": {
        if (args.length === 0) break;
        const scale = parseTimescale(args.join(""));
        if (scale) this.timescale = scale;
        else this.issue("skipped-line", this.cmdLine, "The timescale was not understood: ticks are shown");
        break;
      }
      case "$version": {
        const text = args.join(" ").trim();
        if (text && this.producer === undefined) this.producer = text;
        break;
      }
      case "$scope": this.openScope(args); break;
      case "$upscope": this.closeScope(); break;
      case "$var": this.declare(args); break;
      case "$enddefinitions": this.endDefinitions(); break;
      default: break; // $date, $comment and commands this version does not know are skipped to their $end
    }
  }

  private openScope(args: string[]): void {
    const kindText = (args.length > 1 ? args[0]! : "other").toLowerCase();
    let name = args.length > 1 ? args[1]! : args[0] ?? "";
    if (this.scopeStack.length >= this.limits.maxScopeDepth) {
      this.extraDepth++;
      this.issue("depth-limit", this.cmdLine, `Scopes deeper than ${this.limits.maxScopeDepth} were flattened`);
      return;
    }
    if (name.length > this.limits.maxNameLength) {
      name = name.slice(0, this.limits.maxNameLength);
      this.issue("name-limit", this.cmdLine, "A scope name was cut");
    }
    const parent = this.scopeStack.length ? this.scopeStack[this.scopeStack.length - 1]! : -1;
    const kind = SCOPE_KIND_INDEX.get(kindText) ?? OTHER_SCOPE_KIND;
    const id = this.header.addScope(name, parent, kind);
    this.scopeStack.push(id);
    if (this.subset) this.scopePaths[id] = parent >= 0 ? `${this.scopePaths[parent]}.${name}` : name;
  }

  private closeScope(): void {
    if (this.extraDepth > 0) this.extraDepth--;
    else if (this.scopeStack.length > 0) this.scopeStack.pop();
    else this.issue("skipped-line", this.cmdLine, "An $upscope without a scope was skipped");
  }

  private getId(id: string): number {
    const key = idKey(id);
    if (key < 0) return this.idStr.get(id) ?? 0;
    if (key < FAST_IDS) return key < this.idTable.length ? this.idTable[key]! : 0;
    return this.idNum.get(key) ?? 0;
  }

  private setId(id: string, value: number): void {
    const key = idKey(id);
    if (key < 0) { this.idStr.set(id, value); return; }
    if (key >= FAST_IDS) { this.idNum.set(key, value); return; }
    if (key >= this.idTable.length) {
      const next = new Int32Array(Math.min(FAST_IDS, Math.max(key + 1, this.idTable.length * 2)));
      next.set(this.idTable);
      this.idTable = next;
    }
    this.idTable[key] = value;
  }

  private declare(args: string[]): void {
    const line = this.cmdLine;
    if (args.length < 4) { this.issue("skipped-line", line, "A $var command with fewer than four fields was skipped"); return; }
    if (this.declared >= this.limits.maxSignals) { this.setLimit("too-many-signals", this.declared + 1, this.limits.maxSignals); return; }
    const type = args[0]!.toLowerCase();
    let width = Number.parseInt(args[1]!, 10);
    if (!(width >= 1)) width = 1;
    const id = args[2]!;
    let nameEnd = args.length;
    let rangeKind: number = HEADER_FLAG.rangeNone;
    let msb = 0;
    let lsb = 0;
    if (args.length - 3 > 1) {
      const match = RANGE.exec(args[args.length - 1]!);
      if (match) {
        const a = Number(match[1]);
        const b = match[2] !== undefined ? Number(match[2]) : a;
        if (Math.abs(a) <= 2147483647 && Math.abs(b) <= 2147483647) {
          rangeKind = match[2] !== undefined ? HEADER_FLAG.rangeBus : HEADER_FLAG.rangeBit;
          msb = a;
          lsb = b;
          nameEnd--;
        }
      }
    }
    let name = nameEnd - 3 === 1 ? args[3]! : args.slice(3, nameEnd).join(" ");
    if (name.length > this.limits.maxNameLength) {
      name = name.slice(0, this.limits.maxNameLength);
      this.issue("name-limit", line, "A signal name was cut");
    }
    const kind = type === "real" || type === "realtime" || type === "shortreal" ? K_REAL
      : type === "string" ? K_STR : type === "event" ? K_EVENT : width === 1 ? K_BIT : K_VEC;
    const existing = this.getId(id);
    if (existing === 1) return;
    if ((kind === K_BIT || kind === K_VEC) && width > this.limits.maxVectorWidth) {
      this.issue("width-limit", line, `A signal of ${width} bits was skipped (the limit is ${this.limits.maxVectorWidth})`);
      if (existing === 0) this.setId(id, 1);
      return;
    }
    const scope = this.scopeStack.length ? this.scopeStack[this.scopeStack.length - 1]! : -1;
    let selected = true;
    if (this.subset) {
      const base = scope >= 0 ? `${this.scopePaths[scope]}.${name}` : name;
      const range = rangeKind === HEADER_FLAG.rangeBus ? ` [${msb}:${lsb}]` : rangeKind === HEADER_FLAG.rangeBit ? ` [${msb}]` : "";
      selected = this.subset.has(base) || (range !== "" && this.subset.has(base + range));
    }
    const alias = existing >= 2;
    let spec: number;
    if (alias) {
      spec = existing - 2;
      this.aliases++;
    } else {
      spec = this.specKind.length;
      this.specKind.push(kind);
      this.specWidth.push(width);
      this.specEnabled.push(false);
      this.setId(id, spec + 2);
    }
    if (selected) this.specEnabled[spec] = true;
    const flags = (VAR_TYPE_INDEX.get(type) ?? OTHER_VAR_TYPE) | (alias ? HEADER_FLAG.alias : 0) | (rangeKind << HEADER_FLAG.rangeShift);
    this.header.addDecl(name, scope, width, flags, msb, lsb);
    this.declSpec.push(spec);
    this.declared++;
  }

  private endDefinitions(): void {
    const specs = this.specKind.length;
    this.specBuilder = new Int32Array(specs).fill(-1);
    // Stores get their compact index now (the header's store column needs it) but their arrays only when the first change
    // arrives: a 500,000-signal header must not allocate a million typed arrays before a single value is read.
    for (let spec = 0; spec < specs; spec++) {
      if (!this.specEnabled[spec]) continue;
      this.specBuilder[spec] = this.storeKind.length;
      this.storeKind.push(this.specKind[spec]!);
      this.storeWidth.push(this.specWidth[spec]!);
      if (this.specKind[spec] === K_VEC) this.maxStride = Math.max(this.maxStride, (this.specWidth[spec]! + 31) >>> 5);
    }
    this.builders = new Array<StoreBuilder | undefined>(this.storeKind.length);
    for (let decl = 0; decl < this.declared; decl++) {
      const builder = this.specBuilder[this.declSpec[decl]!]!;
      this.header.setStore(decl, builder >= 0 ? builder : NO_STORE);
    }
    this.packed = this.header.finish();
    this.sw = new Uint32Array(this.maxStride);
    this.su = new Uint32Array(this.maxStride);
    this.sz = new Uint32Array(this.maxStride);
    this.maxBits = 32 * this.maxStride;
    this.mode = 1;
    this.headerBytes = this.tokenEnd;
    if (this.modelBytes > this.maxModelBytes) this.setLimit("model-budget", this.modelBytes, this.maxModelBytes);
    if (this.onHeader) {
      this.onHeader({ producer: this.producer, timescale: this.timescale, packed: this.packed, declared: this.declared, aliases: this.aliases });
    }
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Body

  private lookup(buf: Uint8Array, s: number, e: number): number {
    if (e - s <= 8) {
      let key = 0;
      let valid = true;
      for (let p = s; p < e; p++) {
        const c = buf[p]!;
        if (c < 33 || c > 126) { valid = false; break; }
        key = key * 95 + (c - 32);
      }
      if (valid) {
        if (key < FAST_IDS) return key < this.idTable.length ? this.idTable[key]! : 0;
        return this.idNum.get(key) ?? 0;
      }
    }
    return this.idStr.size === 0 ? 0 : this.idStr.get(decodeBytes(buf, s, e)) ?? 0;
  }

  private bodyToken(buf: Uint8Array, s: number, e: number): void {
    const c = buf[s]!;
    if (this.skip !== 0) {
      if (e - s === 4 && c === 36 && buf[s + 1] === 101 && buf[s + 2] === 110 && buf[s + 3] === 100) this.skip = 0;
      else if (this.skip === 2 && c === 35) this.timeToken(buf, s, e);
      return;
    }
    if (this.expect !== 0) { this.finishPending(buf, s, e); return; }
    if (c === 35) { this.timeToken(buf, s, e); return; }
    const code = SC[c]!;
    if (code >= 0) { this.scalarRecord(buf, s, e, code); return; }
    switch (c) {
      case 98: case 66: this.vectorValue(buf, s, e); return;
      case 114: case 82: this.realValue(buf, s, e); return;
      case 115: case 83: this.pendStr = decodeBytes(buf, s + 1, e); this.pendLine = this.tokenLine; this.expect = 3; return;
      case 36: this.commandToken(buf, s, e); return;
      default: this.issue("skipped-line", this.tokenLine, "An unknown token was skipped in the data"); return;
    }
  }

  private commandToken(buf: Uint8Array, s: number, e: number): void {
    switch (decodeBytes(buf, s, e)) {
      case "$dumpvars": case "$dumpall": case "$end": return;
      case "$dumpoff": if (this.offFrom === null) this.offFrom = this.seenTime; return;
      case "$dumpon":
        if (this.offFrom !== null) {
          if (this.seenTime > this.offFrom) this.gaps.push(this.offFrom, this.seenTime);
          this.offFrom = null;
        }
        return;
      case "$vcdclose": this.skip = 2; return;
      default: this.skip = 1; // $comment and every command this version does not know: skipped to $end
    }
  }

  // time ----------------------------------------------------------------------------------------------------------------

  private badTime(): void {
    this.issue("skipped-line", this.tokenLine, "A timestamp that is not a number was skipped");
  }

  private backwards(): void {
    this.issue("time-order", this.tokenLine, "A timestamp went backwards and was kept at the previous time");
  }

  private timeToken(buf: Uint8Array, s: number, e: number): void {
    const len = e - s - 1;
    if (len <= 0) { this.badTime(); return; }
    if (len <= 15) {
      let t = 0;
      for (let k = s + 1; k < e; k++) {
        const d = buf[k]! - 48;
        if (d < 0 || d > 9) { this.badTime(); return; }
        t = t * 10 + d;
      }
      if (this.seenBig !== null) { this.backwards(); return; }
      if (t > this.seenTime) { this.seenTime = t; this.seenText = null; this.pending = true; }
      else if (t < this.seenTime) this.backwards();
      return;
    }
    const text = decodeBytes(buf, s + 1, e);
    if (len > 40 || !/^\d+$/.test(text)) { this.badTime(); return; }
    const big = BigInt(text);
    const current = this.seenBig ?? BigInt(this.seenTime);
    if (big < current) { this.backwards(); return; }
    if (big === current) return;
    this.pending = true;
    this.seenTime = Number(big);
    if (big > MAX_SAFE_BIG) {
      this.seenBig = big;
      this.seenText = big.toString();
      if (BigInt(this.seenTime) !== big) this.issue("inexact-time", this.tokenLine, "A timestamp above 2^53 cannot be held exactly");
    } else {
      this.seenBig = null;
      this.seenText = null;
    }
  }

  /** The first change after a timestamp allocates its step. */
  private commit(): void {
    this.pending = false;
    const n = this.nTimes;
    let t = this.seenTime;
    if (n > 0 && t <= this.times[n - 1]!) t = nextDouble(this.times[n - 1]!);
    if (n === this.times.length) {
      const next = new Float64Array(n * 2);
      next.set(this.times);
      this.times = next;
      this.grew(next.byteLength - n * 8);
    }
    this.times[n] = t;
    if (this.seenText !== null) {
      if (!this.exactTimes) this.exactTimes = new Map();
      this.exactTimes.set(n, this.seenText);
    }
    this.curIdx = n;
    this.nTimes = n + 1;
  }

  // records -------------------------------------------------------------------------------------------------------------

  private scalarRecord(buf: Uint8Array, s: number, e: number, code: number): void {
    if (e - s < 2) {
      this.issue(this.final ? "truncated" : "skipped-line", this.tokenLine, this.final ? "The file ends inside a value change" : "A value without an id code was skipped");
      return;
    }
    const v = this.lookup(buf, s + 1, e);
    if (v < 2) { if (v === 0) this.issue("skipped-line", this.tokenLine, "A value change for an id code that was never declared was skipped"); return; }
    const bi = this.specBuilder[v - 2]!;
    if (bi < 0) return;
    this.applyState(this.builders[bi] ?? this.makeBuilder(bi), code, this.tokenLine);
  }

  private makeBuilder(index: number): StoreBuilder {
    const builder = new StoreBuilder(KINDS[this.storeKind[index]!]!, this.storeWidth[index]!);
    this.builders[index] = builder;
    this.grew(builder.bytes);
    return builder;
  }

  /** A scalar value (state code 0 to 8) for a store of any kind. */
  private applyState(b: StoreBuilder, code: number, line: number): void {
    switch (b.kind) {
      case "bit": {
        const n = b.n;
        if (n > 0 && b.state![n - 1] === code) { this.repeats++; return; }
        if (this.pending) this.commit();
        if (n === b.cap) this.grew(b.grow());
        b.ts[n] = this.curIdx;
        b.state![n] = code;
        b.n = n + 1;
        this.changes++;
        this.used += 5;
        return;
      }
      case "event": {
        if (code !== 1) return;
        if (this.pending) this.commit();
        if (b.n === b.cap) this.grew(b.grow());
        b.ts[b.n++] = this.curIdx;
        this.changes++;
        this.used += 4;
        return;
      }
      case "vec": {
        // A scalar for a vector: a vector of one digit, extended to the left.
        this.sw[0] = code === 1 ? 1 : 0;
        this.pendLen = 1;
        this.pendWords = 1;
        this.pendUnk = code > 1;
        this.pendStr = STATE_CHARS[code]!;
        this.pendLine = line;
        this.pushVector(b);
        return;
      }
      default: this.issue("skipped-line", line, "A scalar value for a real or string variable was skipped"); return;
    }
  }

  private vectorValue(buf: Uint8Array, s: number, e: number): void {
    const L = e - s - 1;
    this.pendLine = this.tokenLine;
    if (L <= 0) { this.issue("skipped-line", this.tokenLine, "An empty vector value was skipped"); this.expect = 4; return; }
    const sw = this.sw;
    const words = Math.min(this.maxStride, (L + 31) >>> 5);
    for (let k = 0; k < words; k++) sw[k] = 0;
    const maxBits = this.maxBits;
    let unknown = false;
    for (let p = e - 1, k = 0; p > s; p--, k++) {
      const d = buf[p]!;
      if (d === 49) { if (k < maxBits) sw[k >>> 5] |= 1 << (k & 31); } else if (d !== 48) unknown = true;
    }
    if (unknown) {
      const text = decodeBytes(buf, s + 1, e).toLowerCase();
      if (!BITS.test(text)) { this.issue("skipped-line", this.tokenLine, "A vector with an unknown digit was skipped"); this.expect = 4; return; }
      this.pendStr = text;
    }
    this.pendLen = L;
    this.pendWords = words;
    this.pendUnk = unknown;
    this.expect = 1;
  }

  private realValue(buf: Uint8Array, s: number, e: number): void {
    this.pendLine = this.tokenLine;
    const text = decodeBytes(buf, s + 1, e);
    if (text.length === 0) { this.issue("skipped-line", this.tokenLine, "An empty real value was skipped"); this.expect = 4; return; }
    let value = Number(text);
    if (Number.isNaN(value)) {
      const lower = text.toLowerCase();
      if (/^[+-]?nan$/.test(lower)) value = NaN;
      else if (/^\+?inf(inity)?$/.test(lower)) value = Infinity;
      else if (/^-inf(inity)?$/.test(lower)) value = -Infinity;
      else { this.issue("skipped-line", this.tokenLine, "A real value that is not a number was skipped"); this.expect = 4; return; }
    }
    this.pendReal = value;
    this.expect = 2;
  }

  private finishPending(buf: Uint8Array, s: number, e: number): void {
    const kind = this.expect;
    this.expect = 0;
    if (kind === 4) return;
    const v = this.lookup(buf, s, e);
    if (v < 2) { if (v === 0) this.issue("skipped-line", this.tokenLine, "A value change for an id code that was never declared was skipped"); return; }
    const bi = this.specBuilder[v - 2]!;
    if (bi < 0) return;
    const b = this.builders[bi] ?? this.makeBuilder(bi);
    if (kind === 1) this.vectorRecord(b);
    else if (kind === 2) this.realRecord(b);
    else this.stringRecord(b);
  }

  private vectorRecord(b: StoreBuilder): void {
    switch (b.kind) {
      case "vec": this.pushVector(b); return;
      case "bit": {
        // The vector form for a one-bit variable (some writers use it): the last digit is the value.
        const code = this.pendUnk ? STATE_CHARS.indexOf(this.pendStr[this.pendStr.length - 1]!) : this.sw[0]! & 1;
        if (this.pendLen > 1) this.issue("skipped-line", this.pendLine, "A vector longer than its one-bit signal was cut");
        this.applyState(b, code, this.pendLine);
        return;
      }
      case "event": this.applyState(b, 1, this.pendLine); return;
      default: this.issue("skipped-line", this.pendLine, "A vector value for a real or string variable was skipped"); return;
    }
  }

  private pushVector(b: StoreBuilder): void {
    const W = b.width;
    const S = b.stride;
    const L = this.pendLen;
    const sw = this.sw;
    if (L > W) this.issue("skipped-line", this.pendLine, "A vector longer than its signal was cut to the signal's width");
    if (!this.pendUnk) {
      for (let k = this.pendWords; k < S; k++) sw[k] = 0;
      if (L > W && (W & 31) !== 0) sw[S - 1] &= ((1 << (W & 31)) - 1) >>> 0;
      if (b.vecSameAsLast(sw, null, null, null)) { this.repeats++; return; }
      if (this.pending) this.commit();
      if (b.n === b.cap) this.grew(b.grow());
      b.pushVec(this.curIdx, sw, null, null, null);
      this.changes++;
      this.used += 4 + 4 * S * (1 + (b.unknown ? 1 : 0) + (b.zplane ? 1 : 0));
      return;
    }
    // Four-state and VHDL digits: build the canonical text of the full width, then the planes.
    let text = this.pendStr;
    if (L > W) text = text.slice(L - W);
    else if (L < W) {
      const first = text.charAt(0);
      text = (first === "0" || first === "1" ? "0" : first).repeat(W - L) + text;
    }
    const su = this.su;
    const sz = this.sz;
    for (let k = 0; k < S; k++) { sw[k] = 0; su[k] = 0; sz[k] = 0; }
    let hasZ = false;
    let ext = false;
    for (let bit = 0; bit < W; bit++) {
      const ch = text.charCodeAt(W - 1 - bit);
      const word = bit >>> 5;
      const mask = 1 << (bit & 31);
      if (ch === 49) sw[word] |= mask;
      else if (ch === 48) continue;
      else if (ch === 120) su[word] |= mask;
      else if (ch === 122) { su[word] |= mask; sz[word] |= mask; hasZ = true; } else { su[word] |= mask; ext = true; }
    }
    const extText = ext ? text : null;
    if (b.vecSameAsLast(sw, su, hasZ || b.zplane ? sz : null, extText)) { this.repeats++; return; }
    if (this.pending) this.commit();
    if (b.n === b.cap) this.grew(b.grow());
    this.grew(b.ensureUnknown());
    if (hasZ) this.grew(b.ensureZ());
    b.pushVec(this.curIdx, sw, su, hasZ || b.zplane ? sz : null, extText);
    this.changes++;
    this.used += 4 + 4 * S * (1 + (b.unknown ? 1 : 0) + (b.zplane ? 1 : 0));
  }

  private realRecord(b: StoreBuilder): void {
    if (b.kind !== "real") { this.issue("skipped-line", this.pendLine, "A real value for a variable that is not real was skipped"); return; }
    const n = b.n;
    const value = this.pendReal;
    if (n > 0 && Object.is(b.f64![n - 1], value)) { this.repeats++; return; }
    if (this.pending) this.commit();
    if (n === b.cap) this.grew(b.grow());
    b.ts[n] = this.curIdx;
    b.f64![n] = value;
    b.n = n + 1;
    this.changes++;
    this.used += 12;
  }

  private stringRecord(b: StoreBuilder): void {
    if (b.kind !== "str") { this.issue("skipped-line", this.pendLine, "A string value for a variable that is not a string was skipped"); return; }
    const text = this.pendStr;
    let index = b.strIndex!.get(text);
    if (index === undefined) {
      const cost = text.length * 2 + 48;
      if (this.stringBytes + cost > this.limits.maxStringTableBytes) {
        this.issue("skipped-line", this.pendLine, "A string was skipped: the string table is full");
        return;
      }
      this.stringBytes += cost;
      index = b.strings!.length;
      b.strings!.push(text);
      b.strIndex!.set(text, index);
    }
    const n = b.n;
    if (n > 0 && b.words![n - 1] === index) { this.repeats++; return; }
    if (this.pending) this.commit();
    if (n === b.cap) this.grew(b.grow());
    b.ts[n] = this.curIdx;
    b.words![n] = index;
    b.n = n + 1;
    this.changes++;
    this.used += 8;
  }

  // -------------------------------------------------------------------------------------------------------------------
  // End of input

  finish(): ParseOutcome {
    if (this.outcome) return this.outcome;
    if (!this.halted && this.carryLen > 0) {
      this.final = true;
      const len = this.carryLen;
      this.carryLen = 0;
      this.tokenLine = this.carryLine;
      this.tokenEnd = this.bytes;
      try { this.token(this.carry, 0, len); } catch (error) { this.fail(error); }
    }
    let outcome: ParseOutcome;
    try {
      outcome = this.buildOutcome();
    } catch (error) {
      outcome = { ok: false, error: { code: error instanceof RangeError ? "alloc" : "internal", message: error instanceof Error ? error.message : "The parser failed" } };
    }
    this.outcome = outcome;
    return outcome;
  }

  private buildOutcome(): ParseOutcome {
    const status = this.status;
    if (status.state === "error") {
      return { ok: false, error: status.error, partial: this.mode === 1 ? this.buildModel() : undefined };
    }
    if (status.state === "limit") {
      const reason = status.limit.reason;
      const error = reason === "model-budget"
        ? { code: "memory-budget" as const, message: "The memory limit was reached while loading" }
        : { code: "too-large" as const, message: reason === "too-many-signals" ? "The file declares too many signals" : "The file is too large" };
      return { ok: false, error, partial: this.mode === 1 && reason === "model-budget" ? this.buildModel() : undefined };
    }
    if (this.mode === 0) {
      if (this.cmdSeen) this.issue("truncated", this.line, "The file ends inside the header");
      const error = { code: "not-a-vcd" as const, message: "The file has no $enddefinitions: it is not a VCD file" };
      return { ok: false, error, partial: this.declared > 0 ? this.buildModel() : undefined };
    }
    if (this.expect === 1 || this.expect === 2 || this.expect === 3 || this.skip !== 0) {
      this.issue("truncated", this.line, "The file ends inside a record: the incomplete last record was dropped");
    }
    return { ok: true, model: this.buildModel() };
  }

  private buildModel(): DigitalModel {
    if (this.offFrom !== null) {
      if (this.seenTime > this.offFrom) this.gaps.push(this.offFrom, this.seenTime);
      this.offFrom = null;
    }
    const header = this.packed ?? this.header.finish();
    const stores: Store[] = [];
    const empty = { u8: new Uint8Array(0), u32: new Uint32Array(0), f64: new Float64Array(0) };
    for (let i = 0; i < this.storeKind.length; i++) {
      const builder = this.builders[i];
      stores.push(builder ? builder.finish() : emptyStore(KINDS[this.storeKind[i]!]!, empty));
    }
    this.builders = [];
    const times = this.nTimes === this.times.length ? this.times : this.times.slice(0, this.nTimes);
    const gaps = Float64Array.from(this.gaps);
    let bytes = times.byteLength + gaps.byteLength;
    for (const store of stores) {
      bytes += store.ts.byteLength + (store.state?.byteLength ?? 0) + (store.words?.byteLength ?? 0)
        + (store.unknown?.byteLength ?? 0) + (store.zplane?.byteLength ?? 0) + (store.f64?.byteLength ?? 0);
    }
    const model: DigitalModel = {
      kind: "digital",
      times,
      endTime: this.nTimes > 0 ? Math.max(this.seenTime, times[this.nTimes - 1]!) : this.seenTime,
      timescale: this.timescale,
      header,
      stores,
      gaps,
      issues: this.issues,
      issuesCounted: this.issuesCounted,
      stats: { bytes: this.bytes, changes: this.changes, modelBytes: bytes, loadMs: this.startMs < 0 ? 0 : nowMs() - this.startMs, repeats: this.repeats },
    };
    if (this.producer !== undefined) model.producer = this.producer;
    if (this.exactTimes || this.seenText !== null) {
      model.exact = { times: this.exactTimes ?? new Map() };
      if (this.seenText !== null) model.exact.end = this.seenText;
    }
    return model;
  }
}

export function createVcdParser(options: VcdParserOptions): VcdParserHandle {
  return new VcdParserImpl(options);
}

/** Parses a whole source in chunks of `chunkBytes` (default 1 MiB). A convenience for tests, compat and small files. */
export function parseVcdBytes(bytes: Uint8Array, options: Partial<VcdParserOptions> = {}, chunkBytes = 1 << 20): ParseOutcome {
  const parser = createVcdParser({ maxModelBytes: Number.MAX_SAFE_INTEGER, limits: LIMITS, ...options });
  for (let at = 0; at < bytes.length; at += chunkBytes) {
    const status = parser.push(bytes.subarray(at, Math.min(bytes.length, at + chunkBytes)));
    if (status.state !== "ok") break;
  }
  return parser.finish();
}
