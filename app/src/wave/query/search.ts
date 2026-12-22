/**
 * Search by value (docs/WAVEFORM_V2.md 3.1 SRC-01, SRC-05).
 *
 * A search jumps to the next change INTO a matching value: a change whose new value matches while the value before it
 * did not, so a match that lasts zero time counts (fixture 21-glitches). Every scan evaluates the pattern once per
 * change (plus one for the value before the first candidate): the `SearchCounter` of a call lets the tests assert
 * "at most one comparison per change over 1 M changes" (B18).
 *
 * Pattern text follows the row's radix, unless it says its own (`0x`, `0o`, `0b`) or is a value name of the row: those are
 * understood in every view of a bus. In hex, octal and binary `x`, `z` and `?` stand for one digit: `x` an unknown
 * digit, `z` a high-impedance digit, `?` any digit (`0b1x0x`). A bare `x` or `z` is special everywhere: any bit that is
 * x (or any bit that is z), which is what the all-rows scope looks for (SRC-05). Shorter patterns are zero-extended.
 */
import type { Radix, StoreKind, Store } from "../model/types";
import { STATE_CHARS } from "../model/types";
import { decimalAllowed, decimalText, hasUnknownBits } from "./radix";
import { lowerBound, upperBound } from "./digital";

export interface SearchCounter {
  comparisons: number;
}

export interface PatternOptions {
  radix: Radix | undefined;
  width: number;
  kind: StoreKind;
  /** The row's value names (FMT-05): a search for a name matches the values mapped to it. */
  names?: Record<string, string> | null;
}

export type Pattern =
  | { ok: true; kind: "states"; mask: number; text: string }
  | { ok: true; kind: "bits"; width: number; stride: number; care01: Uint32Array; want: Uint32Array; careX: Uint32Array; careZ: Uint32Array; text: string }
  | { ok: true; kind: "unknown"; z: boolean; text: string }
  | { ok: true; kind: "real"; value: number; text: string }
  | { ok: true; kind: "text"; needle: string; text: string }
  | { ok: true; kind: "set"; keys: Set<string>; text: string }
  | { ok: true; kind: "any"; text: string }
  | { ok: false; message: string };

const fail = (message: string): Pattern => ({ ok: false, message });
const X_LIKE = (1 << 2) | (1 << 4) | (1 << 5) | (1 << 8);
const Z_LIKE = 1 << 3;

function setBits(target: Uint32Array, from: number, size: number, width: number, value: number): void {
  for (let k = 0; k < size; k++) {
    const bit = from + k;
    if (bit >= width) break;
    if ((value >> k) & 1) target[bit >>> 5] |= 1 << (bit & 31);
  }
}

function markBits(target: Uint32Array, from: number, size: number, width: number): void {
  for (let k = 0; k < size; k++) {
    const bit = from + k;
    if (bit < width) target[bit >>> 5] |= 1 << (bit & 31);
  }
}

/** A grouped pattern (hex, octal or binary): `bitsPerDigit` bits per digit, wildcards `x`, `z`, `?`. */
function compileGrouped(text: string, digits: string, bitsPerDigit: number, width: number): Pattern {
  const stride = Math.max(1, (width + 31) >>> 5);
  const care01 = new Uint32Array(stride);
  const want = new Uint32Array(stride);
  const careX = new Uint32Array(stride);
  const careZ = new Uint32Array(stride);
  const lower = digits.toLowerCase();
  const total = Math.ceil(width / bitsPerDigit);
  if (lower.length > total) {
    const extra = lower.slice(0, lower.length - total);
    if (/[^0]/.test(extra)) return fail("Longer than the signal");
  }
  const used = Math.min(lower.length, total);
  for (let p = 0; p < used; p++) {
    const ch = lower.charAt(lower.length - 1 - p);
    const from = p * bitsPerDigit;
    if (ch === "?") continue;
    if (ch === "x") { markBits(careX, from, bitsPerDigit, width); continue; }
    if (ch === "z") { markBits(careZ, from, bitsPerDigit, width); continue; }
    const value = Number.parseInt(ch, 16);
    if (Number.isNaN(value) || value >= (1 << bitsPerDigit)) return fail(`Not a digit in this radix: ${ch}`);
    if (from + bitsPerDigit > width && (value >> Math.max(0, width - from)) !== 0) return fail("Value too wide for the signal");
    markBits(care01, from, bitsPerDigit, width);
    setBits(want, from, bitsPerDigit, width, value);
  }
  // Digits the pattern does not mention are zero (a shorter pattern is zero-extended).
  if (lower.length < total) markBits(care01, lower.length * bitsPerDigit, width - lower.length * bitsPerDigit, width);
  return { ok: true, kind: "bits", width, stride, care01, want, careX, careZ, text };
}

function compileNumber(text: string, value: bigint, width: number): Pattern {
  const stride = Math.max(1, (width + 31) >>> 5);
  const care01 = new Uint32Array(stride);
  const want = new Uint32Array(stride);
  const mask = (BigInt(1) << BigInt(width)) - BigInt(1);
  const bits = ((value % (mask + BigInt(1))) + (mask + BigInt(1))) % (mask + BigInt(1));
  for (let k = 0; k < stride; k++) want[k] = Number((bits >> BigInt(32 * k)) & BigInt(0xffffffff));
  markBits(care01, 0, width, width);
  return { ok: true, kind: "bits", width, stride, care01, want, careX: new Uint32Array(stride), careZ: new Uint32Array(stride), text };
}

/** The values whose name is `lower`, or with `part` whose name holds it. */
function namedValues(names: Record<string, string> | null | undefined, lower: string, part: boolean): Set<string> {
  const keys = new Set<string>();
  for (const [key, name] of Object.entries(names ?? {})) if (part ? name.toLowerCase().includes(lower) : name.toLowerCase() === lower) keys.add(key);
  return keys;
}

/** Compiles the text a user typed for a row; the result is reused for every change of the scan. */
export function compilePattern(input: string, options: PatternOptions): Pattern {
  const text = input.trim();
  if (text === "") return fail("Nothing to find");
  const lower = text.toLowerCase();
  const { width, kind } = options;
  if (kind === "event") return { ok: true, kind: "any", text };
  if (kind === "str") return { ok: true, kind: "text", needle: text, text };
  if (kind === "real") {
    const value = /^[+-]?nan$/i.test(text) ? NaN : /^\+?inf(inity)?$/i.test(text) ? Infinity : /^-inf(inity)?$/i.test(text) ? -Infinity : Number(text);
    return Number.isNaN(value) && !/nan/i.test(text) ? fail("Not a number") : { ok: true, kind: "real", value, text };
  }
  if (lower === "x" || lower === "z") return { ok: true, kind: "unknown", z: lower === "z", text };
  if (kind === "bit") {
    let mask = 0;
    for (const ch of /^0[xob][01xz?]$/.test(lower) ? lower.slice(2) : lower) {
      if (ch === "?") mask |= 0x1ff;
      else { const code = STATE_CHARS.indexOf(ch as (typeof STATE_CHARS)[number]); if (code < 0) return fail("A one-bit row takes 0, 1, x, z"); mask |= 1 << code; }
    }
    return { ok: true, kind: "states", mask, text };
  }
  const radix: Radix = options.radix && options.radix !== "names" ? options.radix : "hex";
  if (lower === "0x" && radix !== "bin") return fail("Nothing to find");
  if (/^0x./.test(lower)) return compileGrouped(text, lower.slice(2), 4, width);
  if (/^0o./.test(lower)) return compileGrouped(text, lower.slice(2), 3, width);
  // `0b5` can only be hex digits.
  if (/^0b./.test(lower) && (radix !== "hex" || /^0b[01xz?]+$/.test(lower))) return compileGrouped(text, lower.slice(2), 1, width);
  const named = namedValues(options.names, lower, options.radix === "names");
  if (named.size > 0) return { ok: true, kind: "set", keys: named, text };
  const plain = compilePlain(text, radix, width);
  if (plain.ok || options.radix === "names") return plain;
  const partly = namedValues(options.names, lower, true);
  return partly.size > 0 ? { ok: true, kind: "set", keys: partly, text } : plain;
}

/** A text without a prefix, read as the row shows its values. */
function compilePlain(text: string, radix: Radix, width: number): Pattern {
  const lower = text.toLowerCase();
  switch (radix) {
    case "hex": return compileGrouped(text, lower, 4, width);
    case "oct": return compileGrouped(text, lower, 3, width);
    case "bin": return compileGrouped(text, lower, 1, width);
    case "udec":
    case "sdec": {
      if (!decimalAllowed(width)) return fail("Too wide for decimal");
      if (!/^-?\d{1,80}$/.test(text) || (radix === "udec" && text.startsWith("-"))) return fail("Not a decimal number");
      const value = BigInt(text);
      const limit = BigInt(1) << BigInt(radix === "sdec" ? width - 1 : width);
      if (radix === "sdec" ? value < -limit || value >= limit : value >= limit) return fail("Out of range for the signal");
      return compileNumber(text, value, width);
    }
    case "ascii": {
      if (text.length * 8 > Math.max(8, Math.ceil(width / 8) * 8)) return fail("Longer than the signal");
      let value = BigInt(0);
      for (const ch of text) { const code = ch.charCodeAt(0); if (code > 255) return fail("Not an ASCII character"); value = (value << BigInt(8)) | BigInt(code); }
      if (value >= (BigInt(1) << BigInt(width))) return fail("Value too wide for the signal");
      return compileNumber(text, value, width);
    }
    default: return fail("Unknown radix");
  }
}

// ---------------------------------------------------------------------------------------------------------------------

/** Does change `i` of `store` match the pattern? */
export function matchesChange(store: Store, width: number, i: number, pattern: Pattern, counter?: SearchCounter): boolean {
  if (counter) counter.comparisons++;
  if (!pattern.ok) return false;
  switch (pattern.kind) {
    case "states": return store.kind === "bit" && ((pattern.mask >> store.state![i]!) & 1) === 1;
    case "any": return true;
    case "real": return store.kind === "real" && Object.is(store.f64![i]!, pattern.value);
    case "text": return store.kind === "str" && store.strings![store.words![i]!]!.includes(pattern.needle);
    case "unknown": {
      if (store.kind === "bit") return ((pattern.z ? Z_LIKE : X_LIKE) >> store.state![i]!) % 2 === 1;
      if (store.kind !== "vec" || !hasUnknownBits(store, i)) return false;
      const stride = store.stride ?? 1;
      for (let k = 0; k < stride; k++) {
        const unknown = store.unknown![i * stride + k]!;
        const z = store.zplane ? store.zplane[i * stride + k]! : 0;
        if (((pattern.z ? z : unknown & ~z)) !== 0) return true;
      }
      return false;
    }
    case "set": {
      if (store.kind !== "vec") return false;
      const key = decimalText(store, width, i, false);
      return key !== null && pattern.keys.has(key);
    }
    case "bits": {
      if (store.kind !== "vec") return false;
      const base = i * pattern.stride;
      for (let k = 0; k < pattern.stride; k++) {
        const unknown = store.unknown ? store.unknown[base + k]! : 0;
        const z = store.zplane ? store.zplane[base + k]! : 0;
        const c01 = pattern.care01[k]!;
        if ((c01 & unknown) !== 0) return false;
        if (((store.words![base + k]! ^ pattern.want[k]!) & c01) !== 0) return false;
        if ((pattern.careX[k]! & ~(unknown & ~z)) !== 0) return false;
        if ((pattern.careZ[k]! & ~(unknown & z)) !== 0) return false;
      }
      return true;
    }
    default: return false;
  }
}

export interface FindResult {
  /** The change that enters a matching value. */
  index: number;
  time: number;
  /** The search passed the end (or the start) of the trace and continued from the other side. */
  wrapped: boolean;
}

function scanForward(store: Store, width: number, pattern: Pattern, from: number, to: number, previous: boolean, counter?: SearchCounter): number {
  let before = previous;
  for (let i = from; i < to; i++) {
    const now = matchesChange(store, width, i, pattern, counter);
    if (now && !before) return i;
    before = now;
  }
  return -1;
}

function scanBackward(store: Store, width: number, pattern: Pattern, from: number, to: number, counter?: SearchCounter): number {
  // Changes `from` down to `to` (inclusive); the value before change `to` is checked once.
  if (from < to) return -1;
  let now = matchesChange(store, width, from, pattern, counter);
  for (let i = from; i >= to; i--) {
    const before = i > 0 ? matchesChange(store, width, i - 1, pattern, counter) : false;
    if (now && !before) return i;
    now = before;
  }
  return -1;
}

/**
 * The next change into a match, after `from` (forward) or before it (backward), in time order. With `wrap` the search
 * continues from the other end of the trace and says so. At most one comparison per change, plus one.
 */
export function findValue(
  times: Float64Array, store: Store, width: number, pattern: Pattern, from: number, direction: "forward" | "backward",
  options: { wrap?: boolean; counter?: SearchCounter } = {},
): FindResult | null {
  if (!pattern.ok || store.n === 0) return null;
  const { counter } = options;
  const hit = (index: number, wrapped: boolean): FindResult => ({ index, time: times[store.ts[index]!]!, wrapped });
  if (direction === "forward") {
    const start = upperBound(times, store, from);
    let found = scanForward(store, width, pattern, start, store.n, start > 0 ? matchesChange(store, width, start - 1, pattern, counter) : false, counter);
    if (found >= 0) return hit(found, false);
    if (options.wrap && start > 0) { found = scanForward(store, width, pattern, 0, start, false, counter); if (found >= 0) return hit(found, true); }
    return null;
  }
  const end = lowerBound(times, store, from) - 1;
  let found = scanBackward(store, width, pattern, end, 0, counter);
  if (found >= 0) return hit(found, false);
  if (options.wrap && end < store.n - 1) { found = scanBackward(store, width, pattern, store.n - 1, end + 1, counter); if (found >= 0) return hit(found, true); }
  return null;
}

/** Number of changes into a match, counting at most `limit` (for `3 matches`, `999+`); `capped` says it stopped there. */
export function countMatches(store: Store, width: number, pattern: Pattern, limit = 1000, counter?: SearchCounter): { count: number; capped: boolean } {
  let count = 0;
  let before = false;
  for (let i = 0; i < store.n; i++) {
    const now = matchesChange(store, width, i, pattern, counter);
    if (now && !before) { count++; if (count >= limit) return { count, capped: true }; }
    before = now;
  }
  return { count, capped: false };
}

export interface RowRef {
  store: Store;
  width: number;
}

/** SRC-05: the first change into an unknown (x) or high-impedance (z) value over the displayed rows; names the row. */
export function findUnknownInRows(
  times: Float64Array, rows: RowRef[], kind: "x" | "z", from: number, direction: "forward" | "backward",
  options: { wrap?: boolean; counter?: SearchCounter } = {},
): (FindResult & { row: number }) | null {
  const pattern: Pattern = { ok: true, kind: "unknown", z: kind === "z", text: kind };
  let best: (FindResult & { row: number }) | null = null;
  for (let row = 0; row < rows.length; row++) {
    const found = findValue(times, rows[row]!.store, rows[row]!.width, pattern, from, direction, { counter: options.counter });
    if (!found) continue;
    if (!best || (direction === "forward" ? found.time < best.time : found.time > best.time)) best = { ...found, row };
  }
  if (!best && options.wrap) {
    for (let row = 0; row < rows.length; row++) {
      const found = findValue(times, rows[row]!.store, rows[row]!.width, pattern, direction === "forward" ? -Infinity : Infinity, direction, { counter: options.counter });
      if (found && (!best || (direction === "forward" ? found.time < best.time : found.time > best.time))) best = { ...found, row, wrapped: true };
    }
  }
  return best;
}
