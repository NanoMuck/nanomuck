// Small, dependency-free helpers for bus values (docs/NAND_COURSE_ARCHITECTURE.md section 2:
// "Bus values are non-negative integers 0..2^w-1; helpers convert to/from signed two's complement
// and format as binary/hex/decimal"). Everything here is pure and deterministic.
//
// JavaScript's bitwise operators work on signed 32-bit integers, so a 32-bit bus needs care:
// every function below returns a non-negative number for any width 1..32.

/** The all-ones value of a bus `width` bits wide (1..32), as a non-negative number. */
export function widthMask(width: number): number {
  return width >= 32 ? 0xffffffff : 2 ** width - 1;
}

/** True when `value` is an integer that fits an unsigned bus of `width` bits. */
export function fitsWidth(value: number, width: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= widthMask(width);
}

/** Keep only the low `width` bits of an integer, as a non-negative number. */
export function maskTo(value: number, width: number): number {
  return (value & widthMask(width)) >>> 0;
}

/** Two's complement reading of an unsigned bus value: 0xFFFF as 16 bits is -1. */
export function toSigned(value: number, width: number): number {
  const v = maskTo(value, width);
  const sign = 2 ** (width - 1);
  return v >= sign ? v - 2 ** width : v;
}

/** The unsigned bus value of a signed integer: -1 as 16 bits is 0xFFFF. */
export function toUnsigned(value: number, width: number): number {
  const modulus = 2 ** width;
  return ((value % modulus) + modulus) % modulus;
}

/** Binary text, most significant bit first, in groups of four ("0000 1010"). */
export function formatBin(value: number, width: number, group = 4): string {
  const bits = maskTo(value, width).toString(2).padStart(width, "0");
  if (group <= 0 || width <= group) return bits;
  const parts: string[] = [];
  for (let end = bits.length; end > 0; end -= group) parts.unshift(bits.slice(Math.max(0, end - group), end));
  return parts.join(" ");
}

/** Binary text without grouping, for compact tables and VCD ("00001010"). */
export function formatBinPlain(value: number, width: number): string {
  return maskTo(value, width).toString(2).padStart(width, "0");
}

/** Hexadecimal text with the digits a bus of this width needs ("0x00FF"). */
export function formatHex(value: number, width: number): string {
  return `0x${maskTo(value, width).toString(16).toUpperCase().padStart(Math.ceil(width / 4), "0")}`;
}

/** Bit positions (0 = least significant) in which two bus values differ, ascending. */
export function differingBits(a: number, b: number, width: number): number[] {
  const x = (maskTo(a, width) ^ maskTo(b, width)) >>> 0;
  const bits: number[] = [];
  for (let i = 0; i < width; i++) if ((x >>> i) & 1) bits.push(i);
  return bits;
}

/** "3" for a single bit, "0..7" for a range: the notation used in the language. */
export function rangeText(lo: number, hi: number): string {
  return lo === hi ? String(lo) : `${lo}..${hi}`;
}

/** Collapse a list of ascending bit numbers into runs: [0,1,2,5] -> "0..2, 5". */
export function bitRunsText(bits: readonly number[]): string {
  const runs: string[] = [];
  let i = 0;
  while (i < bits.length) {
    let j = i;
    while (j + 1 < bits.length && bits[j + 1] === bits[j] + 1) j++;
    runs.push(rangeText(bits[i], bits[j]));
    i = j + 1;
  }
  return runs.join(", ");
}

/**
 * Deterministic 32-bit PRNG (mulberry32). Returns a function producing integers in 0..2^32-1.
 * Used for seeded-random vectors and for generating benchmark circuits: Math.random is never used.
 */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
}

/** Plural helper for messages: plural(3, "bit") -> "3 bits". */
export function plural(count: number, noun: string, many = `${noun}s`): string {
  return `${count} ${count === 1 ? noun : many}`;
}

/**
 * Edit distance for spelling suggestions: insertions, deletions, substitutions and swapping two
 * neighbouring letters each cost 1 (optimal string alignment). Capped: returns cap+1 as soon as the
 * distance is known to exceed `cap`.
 */
export function editDistance(a: string, b: string, cap = 3): number {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  let beforePrevious: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  let previousMin = 0;
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, beforePrevious[j - 2] + 1);
      row.push(value);
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > cap && previousMin > cap) return cap + 1;
    beforePrevious = previous;
    previous = row;
    previousMin = rowMin;
  }
  return previous[b.length];
}

/**
 * The closest candidate to `name` within a small edit distance (case-insensitive), if any. Names
 * shorter than three characters only match when they differ by letter case: "a" vs "b" is not a typo.
 */
export function closestName(name: string, candidates: Iterable<string>): string | undefined {
  const lower = name.toLowerCase();
  const allowed = name.length < 3 ? 0 : Math.min(3, Math.floor(name.length / 3) + 1);
  let best: string | undefined;
  let bestDistance = allowed + 1;
  for (const candidate of candidates) {
    if (candidate === name) continue;
    const other = candidate.toLowerCase();
    const distance = other === lower ? 0 : allowed === 0 ? allowed + 1 : editDistance(lower, other, allowed);
    if (distance < bestDistance) { best = candidate; bestDistance = distance; }
  }
  return best;
}
