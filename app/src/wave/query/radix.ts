/**
 * Value text (docs/WAVEFORM_V2.md 3.1 FMT-01, FMT-02, FMT-05): the canonical text of a value, and its text in a radix.
 *
 * The one rule that must never break: an unknown value is never turned into 0. Hex shows `x` or `z` for a whole unknown
 * nibble and `X` or `Z` for a partly unknown one; decimal, signed and ASCII show `x` when any bit is unknown; binary
 * keeps one character per bit. `BigInt` is only called as a function (the safari13 build target rejects literals).
 */
import { STATE_CHARS, type Radix, type StateCode, type Store } from "../model/types";
import { formatNumber } from "../model/time";

/** The order of `R`: hex, unsigned decimal, signed decimal, binary, octal, ASCII (then `names` when a map exists). */
export const RADIX_CYCLE: readonly Radix[] = ["hex", "udec", "sdec", "bin", "oct", "ascii"];
/** Decimal is offered up to this width (`Too wide for decimal` above). */
export const MAX_DECIMAL_BITS = 256;
/** At most this many names per row (FMT-05). */
export const MAX_NAMES = 256;

export function decimalAllowed(width: number): boolean {
  return width <= MAX_DECIMAL_BITS;
}

/** The radix a row starts with: hex for a bus, none (the state character) for a scalar. */
export function defaultRadix(width: number): Radix | undefined {
  return width > 1 ? "hex" : undefined;
}

/** The radix after `current` in the cycle; decimals are skipped for a bus wider than 256 bits. */
export function nextRadix(current: Radix | undefined, options: { hasNames?: boolean; width?: number; reverse?: boolean } = {}): Radix {
  const order: Radix[] = RADIX_CYCLE.filter((radix) => decimalAllowed(options.width ?? 1) || (radix !== "udec" && radix !== "sdec"));
  if (options.hasNames) order.push("names");
  const at = order.indexOf(current ?? "hex");
  const step = options.reverse ? -1 : 1;
  return order[(at < 0 ? 0 : at + step + order.length) % order.length]!;
}

// ---------------------------------------------------------------------------------------------------------------------
// Bits

/** The state (0 to 8) of bit `bit` (0 is the least significant) of change `i` of a vector store of `width` bits. */
export function bitState(store: Store, width: number, i: number, bit: number): StateCode {
  const stride = store.stride ?? 1;
  const word = i * stride + (bit >>> 5);
  const mask = 1 << (bit & 31);
  if (store.unknown && (store.unknown[word]! & mask) !== 0) {
    const ext = store.ext?.get(i);
    if (ext !== undefined) {
      const code = STATE_CHARS.indexOf(ext.charAt(width - 1 - bit) as (typeof STATE_CHARS)[number]);
      return (code < 0 ? 2 : code) as StateCode;
    }
    return store.zplane && (store.zplane[word]! & mask) !== 0 ? 3 : 2;
  }
  return (store.words![word]! & mask) !== 0 ? 1 : 0;
}

/** Does change `i` of a vector store hold any bit that is not 0 or 1? */
export function hasUnknownBits(store: Store, i: number): boolean {
  if (!store.unknown) return false;
  const stride = store.stride ?? 1;
  const base = i * stride;
  for (let k = 0; k < stride; k++) if (store.unknown[base + k]! !== 0) return true;
  return false;
}

/**
 * How unknown a value is, for drawing: 0 known, 1 some bit is x (or a VHDL state), 2 every unknown bit is z.
 * A scalar is judged by its state.
 */
export function unknownKind(store: Store, width: number, i: number): 0 | 1 | 2 {
  if (store.kind === "bit") {
    const state = store.state![i]!;
    return state < 2 ? 0 : state === 3 ? 2 : 1;
  }
  if (store.kind !== "vec" || !hasUnknownBits(store, i)) return 0;
  if (!store.zplane || store.ext?.has(i)) return 1;
  const stride = store.stride ?? 1;
  const base = i * stride;
  for (let k = 0; k < stride; k++) if ((store.unknown![base + k]! & ~store.zplane[base + k]!) !== 0) return 1;
  return 2;
}

// ---------------------------------------------------------------------------------------------------------------------
// Canonical text

function binaryKnown(store: Store, width: number, i: number): string {
  const stride = store.stride ?? 1;
  const base = i * stride;
  let text = "";
  for (let k = stride - 1; k >= 0; k--) text += store.words![base + k]!.toString(2).padStart(32, "0");
  return text.slice(text.length - width);
}

/**
 * The value of change `i` as text: a vector most significant bit first at its full width (`00001010`, `0000010x`), a
 * scalar as its state character, a real as `String(number)`, a string as it is, an event as `1`.
 */
export function canonicalText(store: Store, width: number, i: number): string {
  switch (store.kind) {
    case "bit": return STATE_CHARS[store.state![i]!]!;
    case "real": return String(store.f64![i]!);
    case "str": return store.strings![store.words![i]!]!;
    case "event": return "1";
    default: break;
  }
  if (!hasUnknownBits(store, i)) return binaryKnown(store, width, i);
  const ext = store.ext?.get(i);
  if (ext !== undefined) return ext;
  let text = "";
  for (let bit = width - 1; bit >= 0; bit--) text += STATE_CHARS[bitState(store, width, i, bit)];
  return text;
}

// ---------------------------------------------------------------------------------------------------------------------
// Numbers

/** The unsigned value of a known vector change as a `BigInt` (any width). */
function bigValue(store: Store, i: number): bigint {
  const stride = store.stride ?? 1;
  const base = i * stride;
  let value = BigInt(0);
  for (let k = stride - 1; k >= 0; k--) value = (value << BigInt(32)) | BigInt(store.words![base + k]!);
  return value;
}

/** Unsigned value as a Number when the width is at most 53 bits. */
function smallValue(store: Store, i: number): number {
  const stride = store.stride ?? 1;
  const base = i * stride;
  const low = store.words![base]!;
  return stride > 1 ? store.words![base + 1]! * 4294967296 + low : low;
}

/** The unsigned decimal text of a known vector change; null when it has unknown bits or is wider than 256 bits. */
export function decimalText(store: Store, width: number, i: number, signed: boolean): string | null {
  if (store.kind !== "vec" || hasUnknownBits(store, i) || !decimalAllowed(width)) return null;
  if (width <= 53) {
    const value = smallValue(store, i);
    if (signed && value >= Math.pow(2, width - 1)) return String(value - Math.pow(2, width));
    return String(value);
  }
  const value = bigValue(store, i);
  if (signed && ((value >> BigInt(width - 1)) & BigInt(1)) === BigInt(1)) return (value - (BigInt(1) << BigInt(width))).toString();
  return value.toString();
}

/** Digit for a group of `size` bits starting at `low`: the digit, `x`/`z` for a wholly unknown group, `X`/`Z` for a partly unknown one. */
function groupDigit(store: Store, width: number, i: number, low: number, size: number): string {
  let value = 0;
  let unknown = 0;
  let zs = 0;
  let sameState = -1;
  for (let k = 0; k < size; k++) {
    const state = bitState(store, width, i, low + k);
    if (state === 1) value |= 1 << k;
    else if (state !== 0) {
      unknown++;
      if (state === 3) zs++;
    }
    sameState = k === 0 ? state : sameState === state ? state : -2;
  }
  if (unknown === 0) return value.toString(16).toUpperCase();
  if (unknown === size && sameState >= 0) return STATE_CHARS[sameState]!;
  return zs === unknown ? "Z" : "X";
}

function groupedText(store: Store, width: number, i: number, bitsPerDigit: number): string {
  const digits = Math.ceil(width / bitsPerDigit);
  let text = "";
  // The top digit is judged over the bits the bus has: a 5-bit all-x value is 0xxx, not a partly unknown 0xXx.
  for (let d = digits - 1; d >= 0; d--) text += groupDigit(store, width, i, d * bitsPerDigit, Math.min(bitsPerDigit, width - d * bitsPerDigit));
  return text;
}

function asciiText(store: Store, width: number, i: number): string {
  if (hasUnknownBits(store, i)) return "x";
  const bytes = Math.ceil(width / 8);
  let text = "";
  for (let b = bytes - 1; b >= 0; b--) {
    let value = 0;
    for (let k = 0; k < 8; k++) if (b * 8 + k < width && bitState(store, width, i, b * 8 + k) === 1) value |= 1 << k;
    text += value >= 32 && value < 127 ? String.fromCharCode(value) : ".";
  }
  return text;
}

/** A real value with at most six significant digits: `1.5`, `nan`, `inf`, `-inf`. */
export function formatReal(value: number): string {
  return formatNumber(value, 6);
}

/**
 * The text of change `i` in `radix`. Scalars show their state character in every radix (FMT-02), reals, strings and
 * events ignore the radix, a vector follows it. `names` maps the decimal value to a name and falls back to hex; `x` and
 * `z` are never mapped. A decimal request for a bus wider than 256 bits falls back to hex.
 */
export function formatValue(store: Store, width: number, i: number, radix: Radix | undefined, names?: Record<string, string> | null): string {
  switch (store.kind) {
    case "bit": {
      const text = STATE_CHARS[store.state![i]!]!;
      return radix === "names" && names && Object.prototype.hasOwnProperty.call(names, text) ? names[text]! : text;
    }
    case "real": return formatReal(store.f64![i]!);
    case "str": return store.strings![store.words![i]!]!;
    case "event": return "1";
    default: break;
  }
  let use: Radix = radix ?? "hex";
  if (use === "names") {
    const key = names ? decimalText(store, width, i, false) : null;
    if (key !== null && names && Object.prototype.hasOwnProperty.call(names, key)) return names[key]!;
    use = "hex";
  }
  if ((use === "udec" || use === "sdec") && !decimalAllowed(width)) use = "hex";
  switch (use) {
    case "bin": return `0b${canonicalText(store, width, i)}`;
    case "oct": return `0o${groupedText(store, width, i, 3)}`;
    case "udec": return decimalText(store, width, i, false) ?? "x";
    case "sdec": return decimalText(store, width, i, true) ?? "x";
    case "ascii": return asciiText(store, width, i);
    default:
      if (!hasUnknownBits(store, i)) {
        const stride = store.stride ?? 1;
        const base = i * stride;
        let text = "";
        for (let k = stride - 1; k >= 0; k--) text += store.words![base + k]!.toString(16).padStart(8, "0");
        return `0x${text.slice(text.length - Math.ceil(width / 4)).toUpperCase()}`;
      }
      return `0x${groupedText(store, width, i, 4)}`;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Value names (FMT-05)

export interface NamesParse {
  names: Record<string, string>;
  /** Lines that were not understood, with their 1-based numbers. */
  errors: { line: number; text: string; kind?: NamesErrorKind; value?: string }[];
}

/** `form`: not a value and a name; `wide`: the signal never has that value; `many`: more names than a row may have. */
export type NamesErrorKind = "form" | "wide" | "many";

function keyOf(text: string): string | null {
  const t = text.trim();
  if (/^\d{1,80}$/.test(t)) return BigInt(t).toString();
  const hex = /^0x([0-9a-f]{1,64})$/i.exec(t);
  if (hex) return BigInt(`0x${hex[1]}`).toString();
  const bin = /^0b([01]{1,256})$/i.exec(t);
  if (bin) return BigInt(`0b${bin[1]}`).toString();
  return null;
}

/**
 * A typed table: one `value name` pair per line, the value in decimal, `0x` hex or `0b` binary; `=` or `:` may stand
 * between them. At most 256 names; `width` is the width of the signal, whose values end there.
 */
export function parseNamesTable(text: string, width = Infinity): NamesParse {
  const names: Record<string, string> = Object.create(null) as Record<string, string>;
  const errors: NamesParse["errors"] = [];
  let count = 0;
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line) return;
    const bad = (kind: NamesErrorKind, value?: string): void => { errors.push({ line: index + 1, text: raw, kind, ...(value === undefined ? {} : { value }) }); };
    const match = /^([^\s=:]+)(?:\s*[=:]\s*|\s+)([^=:].*)$/.exec(line);
    const key = match ? keyOf(match[1]!) : null;
    if (!match || key === null) { bad("form"); return; }
    if (BigInt(key).toString(2).length > width) { bad("wide", match[1]!.length > 24 ? `${match[1]!.slice(0, 24)}…` : match[1]!); return; }
    if (!(key in names) && count >= MAX_NAMES) { bad("many"); return; }
    if (!(key in names)) count++;
    names[key] = match[2]!.trim().slice(0, 64);
  });
  return { names: { ...names }, errors };
}

/** A small JSON file `{"TOP.cpu.state": {"0": "IDLE"}}`: the names of `path`, or null when it has none. */
export function parseNamesJson(text: string, path: string): NamesParse | null {
  if (text.length > 65536) return null;
  let data: unknown;
  try { data = JSON.parse(text); } catch { return null; }
  if (!data || typeof data !== "object") return null;
  const entry = (data as Record<string, unknown>)[path];
  if (!entry || typeof entry !== "object") return null;
  const names: Record<string, string> = {};
  const errors: NamesParse["errors"] = [];
  let count = 0;
  for (const [rawKey, value] of Object.entries(entry as Record<string, unknown>)) {
    const key = keyOf(rawKey);
    if (key === null || typeof value !== "string" || count >= MAX_NAMES) { errors.push({ line: 0, text: rawKey }); continue; }
    names[key] = value.slice(0, 64);
    count++;
  }
  return { names, errors };
}
