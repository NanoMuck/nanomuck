// Test vectors: tables, the runner with per-row diagnostics, and tables built from an oracle
// (docs/NAND_COURSE_ARCHITECTURE.md section 2). Coverage is always stated and "exhaustive" is only
// claimed when the rows really are every input combination.

import { mulberry32, plural, widthMask } from "./bits";
import { buildMismatch, diagnoseMismatch, newHistory, updateHistory, type CauseContext, type PinHistory, type PinMismatch } from "./mismatch";
import type { Machine } from "./simulate";
import { DEFAULT_LIMITS, HdlError, type Diagnostic, type PinSpec } from "./types";

export type StepKind = "eval" | "tick" | "tock" | "step";
export type Coverage = "exhaustive" | "directed" | "seeded-random";

export interface VectorRow {
  /** Inputs to set before the step. Inputs not listed keep their value from the previous row. */
  set: Record<string, number>;
  /** What to do after setting: settle, rising edge, falling edge, or both. Default: eval, or step for a clocked table. */
  step?: StepKind;
  /** Expected value of output pins after the step. Outputs not listed are not checked in this row. */
  expect: Record<string, number>;
  note?: string;
}

export interface VectorTable {
  inputs: PinSpec[];
  outputs: PinSpec[];
  clocked: boolean;
  rows: VectorRow[];
  coverage: Coverage;
  /** Plain-English statement of what the rows cover (set by tableFromOracle). */
  coverageNote?: string;
  seed?: number;
  name?: string;
}

/** The step a row performs after its inputs are set. */
export function rowStep(table: Pick<VectorTable, "clocked">, row: Pick<VectorRow, "step">): StepKind {
  return row.step ?? (table.clocked ? "step" : "eval");
}

// ---------------------------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------------------------

export interface RowResult {
  /** Row number from 0. */
  index: number;
  passed: boolean;
  step: StepKind;
  /** Value of every input pin after the row's `set`. */
  inputs: Record<string, number>;
  expected: Record<string, number>;
  /** Value of every output pin after the step. */
  actual: Record<string, number>;
  mismatches: PinMismatch[];
  /** Up to two likely causes derived from the pattern of the failure. */
  causes: string[];
  note?: string;
  /** Set when the row could not be applied at all (for example a value that does not fit a pin). */
  error?: string;
  /** Machine cycle count after the row. */
  cycle: number;
}

export interface VectorResult {
  /** True only when every row ran and every checked output matched. */
  passed: boolean;
  /** False when the time budget stopped the run early or the table could not be used. */
  complete: boolean;
  rowsTotal: number;
  rowsRun: number;
  passedRows: number;
  failedRows: number;
  /** Results of the rows that ran, up to `maxRows`. */
  rows: RowResult[];
  rowsTruncated: boolean;
  /** The first failing rows (up to `maxFailures`), even when `rows` was truncated. */
  failures: RowResult[];
  /** What the rows cover. "exhaustive" here means it was verified, not just claimed. */
  coverage: Coverage;
  coverageStatement: string;
  timedOut: boolean;
  elapsedMs: number;
  /** One sentence for a status line. */
  summary: string;
  /** Problems with the table or its fit to the chip (errors stop the run) and warnings. */
  diagnostics: Diagnostic[];
}

export interface RunOptions {
  /** Wall-clock budget in milliseconds (default 250, the interactive budget). */
  budgetMs?: number;
  /** Failing rows to keep in `failures` (default 20). The count of failures is always complete. */
  maxFailures?: number;
  /** Row results to keep in `rows` (default 5000). */
  maxRows?: number;
  /** Stop at the first failing row. */
  stopOnFailure?: boolean;
}

const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

function plainRecord(): Record<string, number> {
  return Object.create(null) as Record<string, number>;
}

function bitsOf(pins: PinSpec[]): number {
  return pins.reduce((sum, pin) => sum + pin.width, 0);
}

function combinations(bits: number): string {
  return bits <= 30 ? (2 ** bits).toLocaleString("en-US") : `2^${bits}`;
}

/** Verify a table's "exhaustive" claim: every combination of the input pins appears exactly once. */
export function isExhaustive(table: VectorTable): boolean {
  if (table.clocked || table.rows.length === 0) return false;
  const bits = bitsOf(table.inputs);
  if (bits > 24 || table.rows.length !== 2 ** bits) return false;
  const seen = new Set<string>();
  for (const row of table.rows) {
    const key = table.inputs.map(pin => row.set[pin.name]).join(",");
    if (table.inputs.some(pin => typeof row.set[pin.name] !== "number")) return false;
    seen.add(key);
  }
  return seen.size === table.rows.length;
}

/** The coverage that the rows of a table really provide, which may be weaker than what it claims. */
export function effectiveCoverage(table: VectorTable): Coverage {
  if (table.coverage === "exhaustive" && !isExhaustive(table)) return "directed";
  return table.coverage;
}

export function describeCoverage(table: VectorTable): string {
  const bits = bitsOf(table.inputs);
  const rows = table.rows.length;
  const claim = table.coverage;
  const real = effectiveCoverage(table);
  const prefix = claim === "exhaustive" && real !== "exhaustive"
    ? `This table is labelled exhaustive, but its ${rows} rows do not cover all ${combinations(bits)} input combinations, so it is treated as directed. `
    : "";
  if (real === "exhaustive") return `Exhaustive: all ${combinations(bits)} combinations of the ${plural(bits, "input bit")} are checked.`;
  const cycles = table.clocked ? " Each row is one clock step from power-up state, so input sequences are not enumerated." : "";
  const possible = `${combinations(bits)} possible input combination${bits === 0 ? "" : "s"}`;
  if (real === "seeded-random") {
    return `${prefix}Seeded random: ${rows} vectors${table.seed === undefined ? "" : ` (seed ${table.seed})`} out of ${possible}. Passing is evidence, not proof.${cycles}`;
  }
  return `${prefix}Directed: ${rows} chosen vector${rows === 1 ? "" : "s"} out of ${possible}. Passing shows these cases work, not every input.${cycles}`;
}

// ---------------------------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------------------------

function pinList(pins: PinSpec[]): string {
  return pins.map(p => `${p.name}${p.width > 1 ? `[${p.width}]` : ""}`).join(", ") || "none";
}

function validateTable(machine: Machine, table: VectorTable): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const error = (code: string, message: string, hint?: string): void => {
    diagnostics.push({ severity: "error", code, message, hint, line: 0, column: 0 });
  };
  const warn = (code: string, message: string, hint?: string): void => {
    diagnostics.push({ severity: "warning", code, message, hint, line: 0, column: 0 });
  };
  for (const pin of table.inputs) {
    const mine = machine.inputs.find(p => p.name === pin.name);
    if (!mine) error("vectors.unknown-input", `The test sets an input called "${pin.name}", but ${machine.name} has no such input.`, `${machine.name} has inputs: ${pinList(machine.inputs)}. Keep the pin names the lesson asks for.`);
    else if (mine.width !== pin.width) error("vectors.width-mismatch", `Input "${pin.name}" is ${pin.width} bit${pin.width === 1 ? "" : "s"} wide in the test but ${mine.width} in your chip.`, `Declare it as ${pin.width === 1 ? pin.name : `${pin.name}[${pin.width}]`} in the IN list.`);
  }
  for (const pin of table.outputs) {
    const mine = machine.outputs.find(p => p.name === pin.name);
    if (!mine) error("vectors.unknown-output", `The test checks an output called "${pin.name}", but ${machine.name} has no such output.`, `${machine.name} has outputs: ${pinList(machine.outputs)}. Keep the pin names the lesson asks for.`);
    else if (mine.width !== pin.width) error("vectors.width-mismatch", `Output "${pin.name}" is ${pin.width} bit${pin.width === 1 ? "" : "s"} wide in the test but ${mine.width} in your chip.`, `Declare it as ${pin.width === 1 ? pin.name : `${pin.name}[${pin.width}]`} in the OUT list.`);
  }
  for (const pin of machine.inputs) {
    if (!table.inputs.some(p => p.name === pin.name)) warn("vectors.unused-input", `Your chip has an input "${pin.name}" that the test never sets, so it stays 0.`, "Check that the chip's IN list matches the lesson.");
  }
  for (const pin of machine.outputs) {
    if (!table.outputs.some(p => p.name === pin.name)) warn("vectors.unchecked-output", `Your chip has an output "${pin.name}" that the test does not check.`, "Check that the chip's OUT list matches the lesson.");
  }
  return diagnostics;
}

/** Failing rows that get likely causes (the explanation is cheap, but a table can have thousands of failures). */
const MAX_EXPLAINED_ROWS = 200;

interface PinCopies {
  /** Inputs of the same width that the pin has equalled in every row so far. */
  inputs: Map<string, boolean>;
  /** Inputs of the same width that the pin has equalled in every failing row so far. */
  failingInputs: Map<string, boolean>;
  /** Other outputs: equal in every row so far, and expected to differ in at least one row. */
  outputs: Map<string, { always: boolean; differs: boolean }>;
}

function trackCopies(
  all: Map<string, PinCopies>, pin: string, width: number, got: number, want: number,
  inputs: Record<string, number>, inputWidths: Record<string, number>,
  actual: Record<string, number>, expectedRow: Record<string, number>, outputWidths: Map<string, number>,
): void {
  let tracked = all.get(pin);
  if (!tracked) { tracked = { inputs: new Map(), failingInputs: new Map(), outputs: new Map() }; all.set(pin, tracked); }
  for (const name of Object.keys(inputWidths)) {
    if (inputWidths[name] !== width) continue;
    tracked.inputs.set(name, (tracked.inputs.get(name) ?? true) && inputs[name] === got);
    if (got !== want) tracked.failingInputs.set(name, (tracked.failingInputs.get(name) ?? true) && inputs[name] === got);
  }
  for (const other of Object.keys(expectedRow)) {
    if (other === pin || outputWidths.get(other) !== width) continue;
    const state = tracked.outputs.get(other) ?? { always: true, differs: false };
    if (actual[other] !== got) state.always = false;
    if (expectedRow[other] !== want) state.differs = true;
    tracked.outputs.set(other, state);
  }
}

/**
 * Run a table on a machine, starting from the power-up state (the machine is reset first, so a
 * result never depends on what was done to the machine before). Rows run in order; rows after a
 * failure still run, so every failure is reported.
 */
export function runVectors(machine: Machine, table: VectorTable, options: RunOptions = {}): VectorResult {
  const started = now();
  const budget = options.budgetMs ?? DEFAULT_LIMITS.budgetMs;
  const maxFailures = options.maxFailures ?? 20;
  const maxRows = options.maxRows ?? 5000;
  const coverage = effectiveCoverage(table);
  const coverageStatement = describeCoverage(table);
  const diagnostics = validateTable(machine, table);
  const base = {
    rowsTotal: table.rows.length, coverage, coverageStatement, diagnostics,
  };
  if (diagnostics.some(d => d.severity === "error")) {
    return {
      ...base, passed: false, complete: false, rowsRun: 0, passedRows: 0, failedRows: 0, rows: [], rowsTruncated: false, failures: [],
      timedOut: false, elapsedMs: now() - started,
      summary: `The test could not run: ${diagnostics.find(d => d.severity === "error")!.message}`,
    };
  }

  const inputWidths: Record<string, number> = Object.create(null);
  for (const pin of table.inputs) inputWidths[pin.name] = pin.width;
  const outputWidths = new Map<string, number>(table.outputs.map(p => [p.name, p.width]));
  const histories = new Map<string, PinHistory>();
  const copies = new Map<string, PinCopies>();
  const toExplain: { result: RowResult; found: { mismatch: PinMismatch; prevActual?: number; prevExpected?: number }[] }[] = [];
  const rows: RowResult[] = [];
  const failures: RowResult[] = [];
  let passedRows = 0;
  let failedRows = 0;
  let timedOut = false;
  let run = 0;

  machine.reset();
  for (let r = 0; r < table.rows.length; r++) {
    if (now() - started > budget) { timedOut = true; break; }
    const row = table.rows[r];
    const step = rowStep(table, row);
    let error: string | undefined;
    try {
      for (const pin of Object.keys(row.set)) machine.set(pin, row.set[pin]);
      if (step === "eval") machine.eval();
      else if (step === "tick") machine.tick();
      else if (step === "tock") machine.tock();
      else machine.step();
    } catch (caught) {
      if (!(caught instanceof HdlError)) throw caught;
      error = caught.message;
    }
    const inputs = machine.readInputs();
    const actual = machine.readOutputs();
    const expected = plainRecord();
    const mismatches: PinMismatch[] = [];
    const found: { mismatch: PinMismatch; prevActual?: number; prevExpected?: number }[] = [];
    for (const pin of Object.keys(row.expect)) {
      const width = outputWidths.get(pin);
      const want = row.expect[pin];
      if (width === undefined) {
        error = error ?? `The row expects an output called "${pin}", which is not one of the test's outputs.`;
        continue;
      }
      if (typeof want !== "number" || !Number.isInteger(want) || want < 0 || want > widthMask(width)) {
        error = error ?? `The expected value ${String(want)} for "${pin}" does not fit ${width} bit${width === 1 ? "" : "s"}.`;
        continue;
      }
      expected[pin] = want;
      const got = actual[pin];
      let history = histories.get(pin);
      if (!history) { history = newHistory(); histories.set(pin, history); }
      updateHistory(history, got, want, width);
      trackCopies(copies, pin, width, got, want, inputs, inputWidths, actual, row.expect, outputWidths);
      if (got !== want) {
        const mismatch = buildMismatch(pin, width, want, got);
        mismatches.push(mismatch);
        found.push({ mismatch, prevActual: history.prevActual, prevExpected: history.prevExpected });
      }
    }
    const passed = mismatches.length === 0 && error === undefined;
    // Causes are worked out after the run, from patterns over all rows, so the first failing row
    // already knows whether an output was stuck or a copy of an input.
    const result: RowResult = { index: r, passed, step, inputs, expected, actual, mismatches, causes: [], note: row.note, error, cycle: machine.cycle };
    if (found.length > 0 && toExplain.length < MAX_EXPLAINED_ROWS) toExplain.push({ result, found });
    run++;
    if (passed) passedRows++; else {
      failedRows++;
      if (failures.length < maxFailures) failures.push(result);
    }
    if (rows.length < maxRows) rows.push(result);
    if (!passed && options.stopOnFailure) break;
  }

  for (const item of toExplain) {
    for (const entry of item.found) {
      const whole = histories.get(entry.mismatch.pin);
      if (!whole) continue;
      const tracked = copies.get(entry.mismatch.pin);
      const context: CauseContext = {
        history: { ...whole, prevActual: entry.prevActual, prevExpected: entry.prevExpected },
        inputs: item.result.inputs, inputWidths, clocked: table.clocked,
        // One-bit pins: inputs equalled in every row. Buses: inputs equalled in every failing row.
        copiesInputs: tracked ? [...(entry.mismatch.width === 1 ? tracked.inputs : tracked.failingInputs)].filter(([, same]) => same).map(([name]) => name) : [],
        copiesOutputs: tracked ? [...tracked.outputs].filter(([, state]) => state.always && state.differs).map(([name]) => name) : [],
      };
      for (const cause of diagnoseMismatch(entry.mismatch, context)) if (item.result.causes.length < 2) item.result.causes.push(cause);
    }
  }

  const complete = !timedOut && run === table.rows.length;
  const stoppedEarly = !complete && !timedOut;
  const first = failures[0];
  let summary: string;
  if (failedRows === 0 && complete) summary = `All ${run} row${run === 1 ? "" : "s"} passed. ${coverageStatement}`;
  else if (failedRows === 0) summary = `${run} of ${table.rows.length} rows passed before the run stopped${timedOut ? ` (the ${budget} ms time budget ran out; the remaining rows were not checked)` : ""}. ${coverageStatement}`;
  else summary = `${failedRows} of ${run} row${run === 1 ? "" : "s"} failed; the first is row ${first.index + 1}.${timedOut ? ` The ${budget} ms time budget ran out, so ${table.rows.length - run} rows were not checked.` : stoppedEarly ? " The run stopped at the first failure." : ""} ${coverageStatement}`;
  return {
    ...base, passed: failedRows === 0 && complete, complete, rowsRun: run, passedRows, failedRows, rows, rowsTruncated: run > rows.length, failures,
    timedOut, elapsedMs: now() - started, summary,
  };
}

// ---------------------------------------------------------------------------------------------
// Tables from an oracle
// ---------------------------------------------------------------------------------------------

export interface OracleOptions {
  inputs: PinSpec[];
  outputs: PinSpec[];
  /**
   * The behavioural model: input values in, expected output values out. For a clocked table it is
   * called once per row in row order, so it may keep state in a closure.
   */
  oracle: (inputs: Record<string, number>) => Record<string, number>;
  mode: Coverage;
  /** Seed of the pseudo-random generator (default 1). */
  seed?: number;
  /** Rows to generate for "seeded-random" (default 256) and the most rows for "directed" (default 256). */
  count?: number;
  /** Each row is then a full clock step. "exhaustive" is not possible for such a table. */
  clocked?: boolean;
  /** "directed": the vectors to use. When absent, corner cases are generated. */
  vectors?: Record<string, number>[];
  /** Most input bits that "exhaustive" will enumerate (default 16, that is 65,536 rows). */
  maxExhaustiveBits?: number;
  name?: string;
}

interface Candidate {
  values: number[];
  note?: string;
}

function checkOracle(options: OracleOptions, inputs: Record<string, number>): Record<string, number> {
  const raw = options.oracle({ ...inputs });
  const expect = plainRecord();
  for (const pin of options.outputs) {
    const value = raw ? raw[pin.name] : undefined;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > widthMask(pin.width)) {
      throw new HdlError(`The oracle returned ${String(value)} for output "${pin.name}", which is not a ${pin.width}-bit value.`,
        "An oracle must return a whole number from 0 to 2^width - 1 for every output pin of the table.");
    }
    expect[pin.name] = value;
  }
  return expect;
}

function toInputs(pins: PinSpec[], values: number[]): Record<string, number> {
  const inputs = plainRecord();
  pins.forEach((pin, i) => { inputs[pin.name] = values[i]; });
  return inputs;
}

function exhaustiveCandidates(pins: PinSpec[]): Candidate[] {
  const bits = bitsOf(pins);
  const total = 2 ** bits;
  const result: Candidate[] = [];
  for (let n = 0; n < total; n++) {
    let shift = bits;
    const values = pins.map(pin => {
      shift -= pin.width;
      return Math.floor(n / 2 ** shift) % 2 ** pin.width;
    });
    result.push({ values });
  }
  return result;
}

/** A small fixed set of corner cases: the ones that catch stuck, crossed and missing connections. */
function cornerCandidates(pins: PinSpec[]): Candidate[] {
  const seen = new Set<string>();
  const result: Candidate[] = [];
  const add = (values: number[], note: string): void => {
    const key = values.join(",");
    if (seen.has(key)) return;
    seen.add(key);
    result.push({ values, note });
  };
  const zero = pins.map(() => 0);
  const ones = pins.map(p => widthMask(p.width));
  add(zero, "all inputs 0");
  add(ones, "all inputs all ones");
  pins.forEach((pin, i) => {
    const only = zero.slice(); only[i] = ones[i];
    add(only, `only ${pin.name} is all ones`);
  });
  pins.forEach((pin, i) => {
    if (pin.width < 2) return;
    const one = zero.slice(); one[i] = 1;
    add(one, `only ${pin.name} is 1`);
    const top = zero.slice(); top[i] = 2 ** (pin.width - 1);
    add(top, `only the top bit of ${pin.name}`);
  });
  const alt1 = pins.map(p => 0x55555555 & widthMask(p.width));
  const alt2 = pins.map(p => 0xaaaaaaaa & widthMask(p.width));
  add(alt1, "alternating bits 0101");
  add(alt2, "alternating bits 1010");
  // Walking one and walking zero across every input bit, pin by pin.
  pins.forEach((pin, i) => {
    for (let b = 0; b < pin.width; b++) {
      const one = zero.slice(); one[i] = 2 ** b;
      add(one, `only ${pin.name}[${b}] is 1`);
      const hole = ones.slice(); hole[i] = widthMask(pin.width) - 2 ** b;
      add(hole, `every bit is 1 except ${pin.name}[${b}]`);
    }
  });
  return result;
}

function randomCandidates(pins: PinSpec[], count: number, seed: number): Candidate[] {
  const result: Candidate[] = [
    { values: pins.map(() => 0), note: "all inputs 0" },
    { values: pins.map(p => widthMask(p.width)), note: "all inputs all ones" },
  ];
  const next = mulberry32(seed);
  while (result.length < count) {
    result.push({ values: pins.map(pin => next() >>> (32 - pin.width)) });
  }
  return result.slice(0, Math.max(1, count));
}

/**
 * Build a table by asking an oracle (a behavioural model) for the expected outputs. The coverage
 * label is honest: "exhaustive" only when every input combination of an unclocked table is listed.
 * A request that cannot be met is downgraded and the note says so.
 */
export function tableFromOracle(options: OracleOptions): VectorTable {
  const clocked = options.clocked === true;
  const bits = bitsOf(options.inputs);
  const limit = options.maxExhaustiveBits ?? 16;
  const seed = options.seed ?? 1;
  const count = Math.max(1, Math.floor(options.count ?? 256));
  let coverage: Coverage = options.mode;
  let candidates: Candidate[];
  const downgrade: string[] = [];

  if (coverage === "exhaustive" && clocked) {
    coverage = "directed";
    downgrade.push("Exhaustive coverage is not possible for a clocked chip, because its behaviour depends on the sequence of inputs, not only on one set of inputs.");
  } else if (coverage === "exhaustive" && bits > limit) {
    coverage = "seeded-random";
    downgrade.push(`All ${combinations(bits)} input combinations are too many to list (the limit is 2^${limit}), so random vectors are used instead.`);
  }

  if (coverage === "exhaustive") {
    candidates = exhaustiveCandidates(options.inputs);
  } else if (coverage === "seeded-random") {
    candidates = randomCandidates(options.inputs, count, seed);
  } else if (options.vectors) {
    candidates = options.vectors.map(v => ({ values: options.inputs.map(p => v[p.name] ?? 0), note: "supplied vector" }));
  } else {
    candidates = cornerCandidates(options.inputs).slice(0, count);
  }

  const rows: VectorRow[] = candidates.map(candidate => {
    const set = toInputs(options.inputs, candidate.values);
    for (const pin of options.inputs) {
      const value = set[pin.name];
      if (!Number.isInteger(value) || value < 0 || value > widthMask(pin.width)) {
        throw new HdlError(`The vector value ${String(value)} for input "${pin.name}" does not fit ${pin.width} bit${pin.width === 1 ? "" : "s"}.`);
      }
    }
    const row: VectorRow = { set, expect: checkOracle(options, set) };
    if (candidate.note) row.note = candidate.note;
    return row;
  });

  const table: VectorTable = { inputs: options.inputs.map(p => ({ ...p })), outputs: options.outputs.map(p => ({ ...p })), clocked, rows, coverage };
  if (coverage === "seeded-random") table.seed = seed;
  if (options.name) table.name = options.name;
  table.coverageNote = [...downgrade, describeCoverage(table)].join(" ");
  return table;
}
