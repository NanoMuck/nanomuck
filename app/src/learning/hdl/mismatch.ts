// Explaining a failed test row (docs/NAND_COURSE_ARCHITECTURE.md section 2: "A failing row reports
// expected vs actual per output pin as binary and decimal, the bit positions that differ, the row's
// inputs, and one or two likely causes derived from the pattern"). The causes are heuristics over
// the values: they are offered as "likely", never as a verdict.

import { bitRunsText, differingBits, formatBin, maskTo, toSigned, widthMask } from "./bits";

export interface PinMismatch {
  pin: string;
  width: number;
  expected: number;
  actual: number;
  /** Binary, most significant bit first, in groups of four. */
  expectedBin: string;
  actualBin: string;
  expectedDec: number;
  actualDec: number;
  /** Two's complement reading, only for buses (width >= 2). */
  expectedSigned?: number;
  actualSigned?: number;
  /** Bit positions that differ, ascending; bit 0 is the least significant. */
  diffBits: number[];
}

/**
 * What has been seen of one output pin over a run. The runner diagnoses a failing row after the run
 * has finished, so these are whole-run facts ("in every row"), except `prevActual` and
 * `prevExpected`, which belong to the row being explained.
 */
export interface PinHistory {
  /** Rows in which this pin was checked. */
  rows: number;
  /** Rows in which it differed from the expected value. */
  wrong: number;
  allZero: boolean;
  allOnes: boolean;
  /** Every actual value so far was the same. */
  constant: boolean;
  firstActual: number;
  /** Actual and expected value of the row before the current one. */
  prevActual?: number;
  prevExpected?: number;
  /** The expected value has differed between two rows at least once. */
  expectedChanged: boolean;
  /** Rows that have a row before them, and how many of those showed what was expected one row earlier. */
  lateCandidates: number;
  lateMatches: number;
  /** Values of the current row, kept so the next update can move them to prev*. */
  lastActual?: number;
  lastExpected?: number;
}

export function newHistory(): PinHistory {
  return { rows: 0, wrong: 0, allZero: true, allOnes: true, constant: true, firstActual: 0, expectedChanged: false, lateCandidates: 0, lateMatches: 0 };
}

/** Record one row's actual and expected value of a pin. */
export function updateHistory(history: PinHistory, actual: number, expected: number, width: number): void {
  history.prevActual = history.lastActual;
  history.prevExpected = history.lastExpected;
  history.lastActual = actual;
  history.lastExpected = expected;
  history.rows++;
  if (actual !== expected) history.wrong++;
  if (history.prevExpected !== undefined) {
    history.lateCandidates++;
    if (actual === history.prevExpected) history.lateMatches++;
  }
  if (history.rows === 1) history.firstActual = actual;
  if (actual !== 0) history.allZero = false;
  if (actual !== widthMask(width)) history.allOnes = false;
  if (actual !== history.firstActual) history.constant = false;
  if (history.prevExpected !== undefined && expected !== history.prevExpected) history.expectedChanged = true;
}

export function buildMismatch(pin: string, width: number, expected: number, actual: number): PinMismatch {
  const mismatch: PinMismatch = {
    pin, width, expected, actual,
    expectedBin: formatBin(expected, width), actualBin: formatBin(actual, width),
    expectedDec: expected, actualDec: actual,
    diffBits: differingBits(expected, actual, width),
  };
  if (width >= 2) {
    mismatch.expectedSigned = toSigned(expected, width);
    mismatch.actualSigned = toSigned(actual, width);
  }
  return mismatch;
}

export interface CauseContext {
  /** Whole-run statistics of the pin, with `prevActual` / `prevExpected` of the row being explained. */
  history: PinHistory;
  /** Value of every input pin in the failing row. */
  inputs: Record<string, number>;
  inputWidths: Record<string, number>;
  clocked: boolean;
  /** Inputs of the same width that the pin equalled in every row it was checked in. */
  copiesInputs?: string[];
  /** Other outputs the pin equalled in every row, although a different value was expected in some row. */
  copiesOutputs?: string[];
}

// ---- bit-pattern helpers (BigInt keeps 32-bit buses free of sign surprises) ---------------------

function shiftLeft(value: number, k: number, width: number): number {
  return Number((BigInt(value) << BigInt(k)) & BigInt(widthMask(width)));
}
function shiftRight(value: number, k: number): number {
  return Number(BigInt(value) >> BigInt(k));
}
function rotateLeft(value: number, k: number, width: number): number {
  return maskTo(shiftLeft(value, k, width) | shiftRight(value, width - k), width);
}
function reverseBits(value: number, width: number): number {
  let result = 0;
  for (let i = 0; i < width; i++) if ((value >>> i) & 1) result += 2 ** (width - 1 - i);
  return result;
}
function swapBytes16(value: number): number {
  return ((value & 0xff) << 8) | ((value >>> 8) & 0xff);
}

/**
 * Likely causes for one mismatching pin, most specific first. The runner offers at most two per
 * row. A cause is only given when the pattern really is there: a one-bit output that is wrong is
 * always "the opposite" of what was expected, so that is not a cause by itself.
 */
export function diagnoseMismatch(m: PinMismatch, ctx: CauseContext): string[] {
  const causes: string[] = [];
  const { pin, width, expected: e, actual: a } = m;
  const h = ctx.history;
  const mask = widthMask(width);
  const q = `"${pin}"`;
  const run = `${h.rows} row${h.rows === 1 ? "" : "s"}`;

  // Patterns over the whole run.
  if (ctx.clocked && h.rows >= 2 && h.constant && h.expectedChanged) {
    causes.push(`${q} never changed in ${run}, although the value it should hold did. Check that the load (enable) input reaches the storage and that nothing keeps feeding back the old value.`);
  } else if (h.rows >= 2 && h.allZero) {
    causes.push(`${q} was 0 in all ${run} of this run, so it looks stuck at 0. Look for an input wired to false, or a part output that is never used.`);
  } else if (h.rows >= 2 && h.allOnes) {
    causes.push(`${q} was ${width === 1 ? "1" : `all ones (${mask})`} in all ${run} of this run, so it looks stuck. Look for an input wired to true, or a missing Not.`);
  } else if (!ctx.clocked && h.rows >= 2 && h.constant && h.expectedChanged) {
    causes.push(`${q} showed the same value (${a}) in all ${run}, although the expected value changes. Check that the inputs really reach this output.`);
  }

  // "One cycle late" is only claimed when, in every row that has a row before it, the output showed
  // what had been expected in the row before.
  if (ctx.clocked && h.lateCandidates >= 2 && h.lateMatches === h.lateCandidates && !h.constant) {
    causes.push(`${q} shows, in every row, the value that was expected in the row before, so it looks one cycle late. A value may be passing through an extra flip-flop, or be sampled before it is ready.`);
  }

  if (ctx.copiesOutputs && ctx.copiesOutputs.length > 0) {
    const other = ctx.copiesOutputs[0];
    causes.push(`${q} equals the output "${other}" in every row, although they should differ. The two outputs may be wired to the same signal.`);
  }

  if (width >= 2 && a === (~e & mask) >>> 0) {
    causes.push(`Every bit of ${q} is the opposite of what is expected. Look for a missing or extra inverter (Not).`);
  } else if (width >= 2) {
    const diff = m.diffBits;
    if (diff.length === 2 && ((e >>> diff[0]) & 1) !== ((e >>> diff[1]) & 1) && ((a >>> diff[0]) & 1) === ((e >>> diff[1]) & 1)) {
      causes.push(`Bits ${diff[0]} and ${diff[1]} of ${q} look swapped. Check which bit of each part is wired to which output bit.`);
    } else if (popcount(e, width) >= 2 && a === shiftLeft(e, 1, width)) {
      causes.push(`${q} looks like the expected value shifted one bit to the left. Check the bit numbers (an off-by-one in a slice such as x[1..8] instead of x[0..7]).`);
    } else if (popcount(e, width) >= 2 && a === shiftRight(e, 1)) {
      causes.push(`${q} looks like the expected value shifted one bit to the right. Check the bit numbers (an off-by-one in a slice).`);
    } else if (width >= 3 && popcount(e, width) >= 2 && a === rotateLeft(e, 1, width)) {
      causes.push(`${q} looks like the expected value rotated left by one bit. Check where the top bit is wired.`);
    } else if (width >= 3 && popcount(e, width) >= 2 && a === reverseBits(e, width) && e !== a) {
      causes.push(`${q} looks like the expected bits in reverse order. Check that bit 0 of each part goes to bit 0 of the output.`);
    } else if (width === 16 && a === swapBytes16(e)) {
      causes.push(`${q} looks like the expected value with its two bytes swapped. Check the slices [0..7] and [8..15].`);
    }
  }

  // "Passing an input straight through": a one-bit output matches some input half of the time, and a
  // short bus often matches by luck (both are 0), so the claim needs the pattern in every row (one
  // bit) or in every failing row (a bus). A wide non-zero value matching an input once is unlikely luck.
  if (width === 1) {
    if (ctx.copiesInputs && ctx.copiesInputs.length > 0 && h.rows >= 3) {
      const name = ctx.copiesInputs[0];
      causes.push(`${q} equalled the input "${name}" in all ${run}, so the chip may be passing "${name}" straight through. Check the select or enable wiring.`);
    }
  } else if (ctx.copiesInputs && ctx.copiesInputs.length > 0 && h.wrong >= 2) {
    const name = ctx.copiesInputs[0];
    causes.push(`${q} equalled the input "${name}" in all ${h.wrong} failing rows, so the chip may be passing "${name}" straight through. Check the select or enable wiring.`);
  } else if (width >= 8 && a !== 0) {
    const same = Object.entries(ctx.inputs).find(([name, value]) => ctx.inputWidths[name] === width && value === a && value !== e);
    if (same) causes.push(`${q} equals the input "${same[0]}" in this row, so the chip may be passing "${same[0]}" straight through. Check the select or enable wiring.`);
  }

  // Same value as the row before while the expected value moved: for a bus this is a real hint; a
  // single bit stays the same half the time anyway.
  if (width >= 2 && !ctx.clocked && h.prevActual !== undefined && a === h.prevActual && h.prevExpected !== undefined && e !== h.prevExpected && !h.constant) {
    causes.push(`${q} did not change from the previous row although the expected value did, so the input that changed may not reach this output.`);
  }

  if (width >= 2 && (a === maskTo(e + 1, width) || a === maskTo(e - 1, width)) && a !== e) {
    causes.push(`${q} is ${a === maskTo(e + 1, width) ? "one more" : "one less"} than expected. Check the carry-in, the increment, or an off-by-one in a carry chain.`);
  }

  if (width >= 2 && m.diffBits.length === 1) {
    causes.push(`Only bit ${m.diffBits[0]} of ${q} is wrong (bit 0 is the rightmost). Look at the wiring of that single bit: its slice, its index or the part that produces it.`);
  }

  // A wrong one-bit output is always the opposite of the expected value, which says nothing by
  // itself. It is only worth saying when the output was inverted in every row.
  if (width === 1 && causes.length === 0 && h.rows >= 2 && h.wrong === h.rows) {
    causes.push(`${q} was the opposite of the expected value in all ${run}. Look for a missing or extra Not.`);
  }
  return causes;
}

function popcount(value: number, width: number): number {
  let count = 0;
  for (let i = 0; i < width; i++) if ((value >>> i) & 1) count++;
  return count;
}

// ---- explanation text ------------------------------------------------------------------------

export interface ExplainableRow {
  index: number;
  step: string;
  inputs: Record<string, number>;
  mismatches: PinMismatch[];
  causes: string[];
  note?: string;
  error?: string;
}

export interface MismatchExplanation {
  title: string;
  /** One line per input pin, such as `a = 0101 (5)`. */
  inputs: string[];
  /** One line per wrong output pin. */
  pins: string[];
  causes: string[];
  /** Everything as paragraphs separated by newlines, ready to show in a panel. */
  text: string;
}

function decimalText(value: number, width: number, signed?: number): string {
  return width >= 2 && signed !== undefined && signed !== value ? `${value}, or ${signed} as a signed number` : String(value);
}

/** Plain-English description of why a row failed. Used by the UI. */
export function explainMismatch(row: ExplainableRow, widths: Record<string, number> = {}): MismatchExplanation {
  const title = `Row ${row.index + 1} failed${row.step && row.step !== "eval" ? ` (after ${row.step})` : ""}${row.note ? `: ${row.note}` : ""}`;
  const inputs = Object.entries(row.inputs).map(([name, value]) => {
    const width = widths[name] ?? Math.max(1, value.toString(2).length);
    return width > 1 ? `${name} = ${formatBin(value, width)} (${value})` : `${name} = ${value}`;
  });
  const pins = row.mismatches.map(m => {
    const diff = m.diffBits.length > 0 ? `; ${m.diffBits.length === 1 ? "bit" : "bits"} ${bitRunsText(m.diffBits)} ${m.diffBits.length === 1 ? "differs" : "differ"}${m.width > 1 ? " (bit 0 is the rightmost)" : ""}` : "";
    if (m.width === 1) return `${m.pin}: expected ${m.expected}, got ${m.actual}`;
    return `${m.pin}: expected ${m.expectedBin} (${decimalText(m.expectedDec, m.width, m.expectedSigned)}), got ${m.actualBin} (${decimalText(m.actualDec, m.width, m.actualSigned)})${diff}`;
  });
  const lines = [title];
  if (row.error) lines.push(row.error);
  if (inputs.length > 0) lines.push(`Inputs: ${inputs.join(", ")}`);
  lines.push(...pins);
  if (row.causes.length > 0) lines.push(...row.causes.map(c => `Likely cause: ${c}`));
  return { title, inputs, pins, causes: row.causes, text: lines.join("\n") };
}
