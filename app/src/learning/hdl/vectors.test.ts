import { describe, expect, it } from "vitest";
import { HDL_SOLUTIONS as F, describeWithSolutions } from "../testSolutions";
import { makeLibrary } from "./library";
import { buildMismatch, diagnoseMismatch, explainMismatch, newHistory, updateHistory, type CauseContext } from "./mismatch";
import { Machine } from "./simulate";
import * as C from "./testChips";
import { HdlError, type PinSpec } from "./types";
import { describeCoverage, effectiveCoverage, isExhaustive, rowStep, runVectors, tableFromOracle, type VectorTable } from "./vectors";

// Expected tables come from plain arithmetic and hand-derived row numbers (the row of an exhaustive
// table with inputs (a, b, sel) is a * 4 + b * 2 + sel), not from the engine's own helpers.

const bit = (name: string): PinSpec => ({ name, width: 1 });
const bus = (name: string, width: number): PinSpec => ({ name, width });

function build(source: string, learner: Record<string, string> = C.TEST_CHIPS): Machine {
  const built = Machine.build(source, makeLibrary({ learner }));
  expect(built.diagnostics.filter(d => d.severity === "error")).toEqual([]);
  return built.machine!;
}
/** One of the original test circuits of testChips.ts. */
const chip = (name: string): Machine => build(C.TEST_CHIPS[name]);
/** A maintainer circuit for an exercise, or a faulty copy of one: only inside describeWithSolutions. */
const solution = (source: string, extra: Record<string, string> = {}): Machine => build(source, { ...F.FIXTURE_LIBRARY, ...extra });

// ---- tables from independent oracles -----------------------------------------------------------------
const NOT = tableFromOracle({ inputs: [bit("in")], outputs: [bit("out")], mode: "exhaustive", oracle: v => ({ out: 1 - v.in }) });
const AND = tableFromOracle({ inputs: [bit("a"), bit("b")], outputs: [bit("out")], mode: "exhaustive", oracle: v => ({ out: v.a * v.b }) });
const OR = tableFromOracle({ inputs: [bit("a"), bit("b")], outputs: [bit("out")], mode: "exhaustive", oracle: v => ({ out: v.a + v.b > 0 ? 1 : 0 }) });
const XOR = tableFromOracle({ inputs: [bit("a"), bit("b")], outputs: [bit("out")], mode: "exhaustive", oracle: v => ({ out: (v.a + v.b) % 2 }) });
const MUX = tableFromOracle({ inputs: [bit("a"), bit("b"), bit("sel")], outputs: [bit("out")], mode: "exhaustive", oracle: v => ({ out: v.sel === 1 ? v.b : v.a }) });
const DMUX = tableFromOracle({ inputs: [bit("in"), bit("sel")], outputs: [bit("a"), bit("b")], mode: "exhaustive", oracle: v => ({ a: v.sel === 0 ? v.in : 0, b: v.sel === 1 ? v.in : 0 }) });
const HALF = tableFromOracle({ inputs: [bit("a"), bit("b")], outputs: [bit("sum"), bit("carry")], mode: "exhaustive", oracle: v => ({ sum: (v.a + v.b) % 2, carry: v.a + v.b >= 2 ? 1 : 0 }) });
const FULL = tableFromOracle({ inputs: [bit("a"), bit("b"), bit("c")], outputs: [bit("sum"), bit("carry")], mode: "exhaustive", oracle: v => ({ sum: (v.a + v.b + v.c) % 2, carry: v.a + v.b + v.c >= 2 ? 1 : 0 }) });
const ADD4 = tableFromOracle({
  inputs: [bus("a", 4), bus("b", 4), bit("cin")], outputs: [bus("out", 4), bit("cout")], mode: "exhaustive",
  oracle: v => { const t = v.a + v.b + v.cin; return { out: t % 16, cout: t >= 16 ? 1 : 0 }; },
});
const GATE_TABLES: Record<string, VectorTable> = { Not: NOT, And: AND, Or: OR, Xor: XOR, Mux: MUX, DMux: DMUX, HalfAdder: HALF, FullAdder: FULL, Add4: ADD4 };

// The same for the original test circuits.
const IMPLY = tableFromOracle({ inputs: [bit("a"), bit("b")], outputs: [bit("out")], mode: "exhaustive", oracle: v => ({ out: v.a > v.b ? 0 : 1 }) });
const GUARD = tableFromOracle({ inputs: [bit("a"), bit("b"), bit("en")], outputs: [bit("out")], mode: "exhaustive", oracle: v => ({ out: v.en === 1 ? v.a * v.b : v.a }) });
const ORDER = tableFromOracle({ inputs: [bit("a"), bit("b")], outputs: [bit("over"), bit("under")], mode: "exhaustive", oracle: v => ({ over: v.a > v.b ? 1 : 0, under: v.a < v.b ? 1 : 0 }) });
const TAKE_BIT = tableFromOracle({ inputs: [bit("a"), bit("b"), bit("c")], outputs: [bit("diff"), bit("borrow")], mode: "exhaustive", oracle: v => { const left = v.a - v.b - v.c; return { diff: (left + 2) % 2, borrow: left < 0 ? 1 : 0 }; } });
const SUB4 = tableFromOracle({
  inputs: [bus("a", 4), bus("b", 4), bit("bin")], outputs: [bus("out", 4), bit("bout")], mode: "exhaustive",
  oracle: v => { const left = v.a - v.b - v.bin; return { out: (left + 32) % 16, bout: left < 0 ? 1 : 0 }; },
});
const CHIP_TABLES: Record<string, VectorTable> = { Imply: IMPLY, Guard: GUARD, Order: ORDER, TakeBit: TAKE_BIT, Sub4: SUB4 };

/** Clocked table for Sticky: each row is (set, clear); a plain model decides what out must show after the step. */
const STICKY_SEQUENCE = [[1, 0], [0, 0], [0, 1], [0, 0], [1, 0], [0, 1]];
function stickyTable(): VectorTable {
  let stored = 0;
  return tableFromOracle({
    inputs: [bit("set"), bit("clear")], outputs: [bit("out")], mode: "directed", clocked: true,
    vectors: STICKY_SEQUENCE.map(([set, clear]) => ({ set, clear })),
    oracle: v => { stored = v.clear === 1 ? 0 : v.set === 1 ? 1 : stored; return { out: stored }; },
  });
}

/** Clocked table for Bit: each row is (in, load); a plain model decides what out must show after the step. */
const BIT_SEQUENCE = [[1, 1], [0, 1], [0, 0], [1, 0], [1, 1], [0, 0]];
function bitTable(): VectorTable {
  let stored = 0;
  return tableFromOracle({
    inputs: [bit("in"), bit("load")], outputs: [bit("out")], mode: "directed", clocked: true,
    vectors: BIT_SEQUENCE.map(([i, l]) => ({ in: i, load: l })),
    oracle: v => { if (v.load === 1) stored = v.in; return { out: stored }; },
  });
}

describe("tableFromOracle", () => {
  it("lists every input combination in counting order, first pin most significant, with the oracle's outputs", () => {
    expect(AND.coverage).toBe("exhaustive");
    expect(AND.clocked).toBe(false);
    expect(AND.rows.map(r => [r.set.a, r.set.b, r.expect.out])).toEqual([[0, 0, 0], [0, 1, 0], [1, 0, 0], [1, 1, 1]]);
    expect(AND.coverageNote).toBe("Exhaustive: all 4 combinations of the 2 input bits are checked.");
    expect(MUX.rows.map(r => `${r.set.a}${r.set.b}${r.set.sel}`)).toEqual(["000", "001", "010", "011", "100", "101", "110", "111"]);
    expect(MUX.rows.map(r => r.expect.out)).toEqual([0, 0, 0, 1, 1, 0, 1, 1]); // sel ? b : a, row by row
  });

  it("splits a bus pin into its own digits: (a[4], b[4], cin) has 512 distinct rows", () => {
    expect(ADD4.rows).toHaveLength(512);
    expect(new Set(ADD4.rows.map(r => `${r.set.a},${r.set.b},${r.set.cin}`)).size).toBe(512);
    expect(ADD4.rows[0].set).toEqual({ a: 0, b: 0, cin: 0 });
    expect(ADD4.rows[3].set).toEqual({ a: 0, b: 1, cin: 1 });   // 3 = 0 * 32 + 1 * 2 + 1
    expect(ADD4.rows[511].set).toEqual({ a: 15, b: 15, cin: 1 });
    expect(ADD4.rows[511].expect).toEqual({ out: 15, cout: 1 });  // 15 + 15 + 1 = 31 = 1 1111
    expect(isExhaustive(ADD4)).toBe(true);
  });

  it("downgrades an exhaustive request it cannot meet, and says so", () => {
    const wide = tableFromOracle({ inputs: [bus("a", 16), bus("b", 16)], outputs: [bus("out", 16)], mode: "exhaustive", oracle: v => ({ out: (v.a + v.b) % 65536 }) });
    expect(wide.coverage).toBe("seeded-random");
    expect(wide.rows).toHaveLength(256);
    expect(wide.coverageNote).toContain("All 2^32 input combinations are too many to list (the limit is 2^16), so random vectors are used instead.");
    expect(wide.coverageNote).toContain("Seeded random: 256 vectors (seed 1) out of 2^32 possible input combinations.");
    expect(isExhaustive(wide)).toBe(false);

    const limited = tableFromOracle({ inputs: [bus("a", 3), bus("b", 2)], outputs: [bit("out")], mode: "exhaustive", maxExhaustiveBits: 4, oracle: () => ({ out: 0 }) });
    expect(limited.coverage).toBe("seeded-random");

    const clocked = tableFromOracle({ inputs: [bit("in")], outputs: [bit("out")], mode: "exhaustive", clocked: true, oracle: v => ({ out: v.in }) });
    expect(clocked.coverage).toBe("directed");
    expect(clocked.clocked).toBe(true);
    expect(clocked.coverageNote).toContain("Exhaustive coverage is not possible for a clocked chip");
  });

  it("seeded-random tables are reproducible, depend on the seed, fit every pin and start with the two extremes", () => {
    const make = (seed: number, count = 200) => tableFromOracle({
      inputs: [bus("a", 32), bus("b", 7), bit("c")], outputs: [bit("out")], mode: "seeded-random", seed, count,
      oracle: v => ({ out: (v.a + v.b + v.c) % 2 }),
    });
    const one = make(7);
    expect(one.rows).toHaveLength(200);
    expect(one.seed).toBe(7);
    expect(make(7)).toEqual(one);
    expect(make(8).rows.map(r => r.set.a)).not.toEqual(one.rows.map(r => r.set.a));
    expect(one.rows[0].set).toEqual({ a: 0, b: 0, c: 0 });
    expect(one.rows[1].set).toEqual({ a: 4294967295, b: 127, c: 1 });
    for (const row of one.rows) {
      expect(row.set.a).toBeGreaterThanOrEqual(0);
      expect(row.set.a).toBeLessThanOrEqual(4294967295);
      expect(row.set.b).toBeLessThanOrEqual(127);
      expect([0, 1]).toContain(row.set.c);
    }
    expect(one.rows.some(r => r.set.a >= 2 ** 31)).toBe(true);  // the top bit of a 32-bit pin is exercised
    expect(one.coverageNote).toContain("seed 7");
    expect(one.coverageNote).toContain("Passing is evidence, not proof.");
    expect(make(1, 1).rows).toHaveLength(1);
  });

  it("directed tables use the supplied vectors (missing inputs are 0) or generate corner cases", () => {
    const supplied = tableFromOracle({
      inputs: [bus("a", 4), bit("c")], outputs: [bus("out", 4)], mode: "directed",
      vectors: [{ a: 9, c: 1 }, { a: 3 }], oracle: v => ({ out: (v.a + v.c) % 16 }),
    });
    expect(supplied.rows.map(r => [r.set, r.expect])).toEqual([[{ a: 9, c: 1 }, { out: 10 }], [{ a: 3, c: 0 }, { out: 3 }]]);
    expect(supplied.rows[0].note).toBe("supplied vector");
    expect(supplied.coverageNote).toBe("Directed: 2 chosen vectors out of 32 possible input combinations. Passing shows these cases work, not every input.");

    const corners = tableFromOracle({ inputs: [bus("a", 4), bit("c")], outputs: [bit("out")], mode: "directed", oracle: () => ({ out: 0 }) });
    const keys = corners.rows.map(r => `${r.set.a},${r.set.c}`);
    expect(new Set(keys).size).toBe(keys.length); // no duplicates
    for (const wanted of ["0,0", "15,1", "15,0", "0,1", "1,0", "8,0", "5,1", "10,0", "14,1", "7,1"]) expect(keys, wanted).toContain(wanted);
    expect(corners.rows[0].note).toBe("all inputs 0");
    expect(corners.rows[1].note).toBe("all inputs all ones");
    expect(corners.coverage).toBe("directed");
    expect(tableFromOracle({ inputs: [bus("a", 4), bit("c")], outputs: [bit("out")], mode: "directed", count: 3, oracle: () => ({ out: 0 }) }).rows).toHaveLength(3);
  });

  it("checks what the oracle returns: a value that does not fit its pin is an error naming the pin", () => {
    expect(() => tableFromOracle({ inputs: [bit("a")], outputs: [bit("out")], mode: "exhaustive", oracle: () => ({ out: 4 }) }))
      .toThrow('The oracle returned 4 for output "out", which is not a 1-bit value.');
    expect(() => tableFromOracle({ inputs: [bit("a")], outputs: [bus("out", 4)], mode: "exhaustive", oracle: () => ({}) }))
      .toThrow('The oracle returned undefined for output "out", which is not a 4-bit value.');
    expect(() => tableFromOracle({ inputs: [bit("a")], outputs: [bit("out")], mode: "exhaustive", oracle: () => ({ out: 0.5 }) })).toThrow(HdlError);
    expect(() => tableFromOracle({ inputs: [bit("a")], outputs: [bit("out")], mode: "exhaustive", oracle: () => ({ out: -1 }) })).toThrow(HdlError);
    expect(() => tableFromOracle({ inputs: [bus("a", 2)], outputs: [bit("out")], mode: "directed", vectors: [{ a: 4 }], oracle: () => ({ out: 0 }) }))
      .toThrow('The vector value 4 for input "a" does not fit 2 bits.');
  });

  it("gives the oracle a private copy of the inputs, and calls a clocked oracle once per row in order", () => {
    const seen: number[] = [];
    const table = tableFromOracle({
      inputs: [bit("a")], outputs: [bit("out")], mode: "directed", clocked: true, vectors: [{ a: 1 }, { a: 0 }, { a: 1 }],
      oracle: v => { seen.push(v.a); v.a = 99; return { out: 0 }; },
    });
    expect(seen).toEqual([1, 0, 1]);
    expect(table.rows.map(r => r.set.a)).toEqual([1, 0, 1]); // the oracle's scribbling did not reach the table
  });

  it("states the clocked step: every row of a clocked table steps, other tables evaluate", () => {
    expect(rowStep({ clocked: true }, {})).toBe("step");
    expect(rowStep({ clocked: false }, {})).toBe("eval");
    expect(rowStep({ clocked: true }, { step: "tick" })).toBe("tick");
    expect(rowStep({ clocked: false }, { step: "step" })).toBe("step");
  });

  it("is deterministic: the same options give the same table", () => {
    const opts = { inputs: [bus("a", 8), bus("b", 8)], outputs: [bus("out", 8)], mode: "seeded-random" as const, seed: 42, oracle: (v: Record<string, number>) => ({ out: (v.a ^ v.b) & 255 }) };
    expect(JSON.stringify(tableFromOracle(opts))).toBe(JSON.stringify(tableFromOracle(opts)));
  });
});

describe("coverage is stated honestly", () => {
  const twoBit = { inputs: [bit("a"), bit("b")], outputs: [bit("out")], clocked: false };
  it("treats a table labelled exhaustive as directed when rows are missing or repeated", () => {
    const missing: VectorTable = { ...twoBit, coverage: "exhaustive", rows: [{ set: { a: 0, b: 0 }, expect: { out: 0 } }, { set: { a: 0, b: 1 }, expect: { out: 0 } }, { set: { a: 1, b: 0 }, expect: { out: 0 } }] };
    expect(isExhaustive(missing)).toBe(false);
    expect(effectiveCoverage(missing)).toBe("directed");
    expect(describeCoverage(missing)).toBe(
      "This table is labelled exhaustive, but its 3 rows do not cover all 4 input combinations, so it is treated as directed. Directed: 3 chosen vectors out of 4 possible input combinations. Passing shows these cases work, not every input.");
    const repeated: VectorTable = { ...missing, rows: [...missing.rows, { set: { a: 1, b: 0 }, expect: { out: 0 } }] };
    expect(isExhaustive(repeated)).toBe(false);
  });

  it("accepts a hand-built exhaustive table in any row order, and rejects one that leaves an input out", () => {
    const rows = [[1, 1], [0, 1], [1, 0], [0, 0]].map(([a, b]) => ({ set: { a, b }, expect: { out: a & b } }));
    expect(isExhaustive({ ...twoBit, coverage: "exhaustive", rows })).toBe(true);
    expect(isExhaustive({ ...twoBit, coverage: "exhaustive", rows: rows.map(r => ({ ...r, set: { a: r.set.a } })) })).toBe(false);
  });

  it("never calls a clocked or empty table exhaustive", () => {
    expect(isExhaustive({ ...twoBit, clocked: true, coverage: "exhaustive", rows: AND.rows })).toBe(false);
    expect(isExhaustive({ ...twoBit, coverage: "exhaustive", rows: [] })).toBe(false);
  });

  it("describes a table with no inputs without saying '1 combinations'", () => {
    expect(describeCoverage({ inputs: [], outputs: [bit("out")], clocked: true, coverage: "directed", rows: [{ set: {}, expect: { out: 1 } }] })).toBe(
      "Directed: 1 chosen vector out of 1 possible input combination. Passing shows these cases work, not every input. Each row is one clock step from power-up state, so input sequences are not enumerated.");
  });

  it("a run reports the coverage it really had, not the one the table claimed", () => {
    const claimed: VectorTable = { ...twoBit, coverage: "exhaustive", rows: IMPLY.rows.slice(0, 2) };
    const result = runVectors(chip("Imply"), claimed);
    expect(result.coverage).toBe("directed");
    expect(result.coverageStatement).toContain("labelled exhaustive, but its 2 rows do not cover all 4");
    expect(result.passed).toBe(true); // the rows it has are fine; the statement is what changes
    expect(result.summary).toContain("treated as directed");
  });
});

function expectFullPass(machine: Machine, table: VectorTable): void {
  const result = runVectors(machine, table);
  expect(result.diagnostics).toEqual([]);
  expect(result.passed).toBe(true);
  expect(result.complete).toBe(true);
  expect(result.timedOut).toBe(false);
  expect(result.rowsTotal).toBe(table.rows.length);
  expect(result.rowsRun).toBe(table.rows.length);
  expect(result.passedRows).toBe(table.rows.length);
  expect(result.failedRows).toBe(0);
  expect(result.failures).toEqual([]);
  expect(result.coverage).toBe("exhaustive");
  expect(result.rows.every(r => r.passed && r.mismatches.length === 0 && r.causes.length === 0)).toBe(true);
}

/** The run of a faulty chip fails on exactly these 0-based rows. */
function expectFailingRows(machine: Machine, table: VectorTable, failing: number[]): void {
  const result = runVectors(machine, table);
  expect(result.passed).toBe(false);
  expect(result.failures.map(r => r.index)).toEqual(failing);
  expect(result.failedRows).toBe(failing.length);
  expect(result.passedRows).toBe(table.rows.length - failing.length);
  expect(result.summary).toContain(`${failing.length} of ${table.rows.length} rows failed; the first is row ${failing[0] + 1}.`);
}

describe("runVectors: correct chips pass, with an exact summary", () => {
  for (const [name, table] of Object.entries(CHIP_TABLES)) {
    it(`${name} passes its exhaustive table (${table.rows.length} rows)`, () => expectFullPass(chip(name), table));
  }

  it("says exactly what was covered", () => {
    expect(runVectors(chip("Imply"), IMPLY).summary).toBe("All 4 rows passed. Exhaustive: all 4 combinations of the 2 input bits are checked.");
    const flip = build("CHIP Flip { IN in; OUT out; PARTS: Not(in=in, out=out); }");
    expect(runVectors(flip, NOT).summary).toBe("All 2 rows passed. Exhaustive: all 2 combinations of the 1 input bit are checked.");
  });

  it("reports the machine's cycle count after each row of a clocked run", () => {
    const toggle = chip("Toggle");
    const table: VectorTable = {
      inputs: [], outputs: [bit("out")], clocked: true, coverage: "directed",
      rows: [{ set: {}, expect: { out: 1 } }, { set: {}, expect: { out: 0 } }, { set: {}, expect: { out: 1 } }],
    };
    expect(runVectors(toggle, table).rows.map(r => r.cycle)).toEqual([1, 2, 3]);
  });
});

describeWithSolutions("runVectors: the course solutions pass, and faulty copies of them fail on exactly the rows a hand count predicts", () => {
  for (const [name, table] of Object.entries(GATE_TABLES)) {
    it(`${name} passes its exhaustive table (${table.rows.length} rows)`, () => expectFullPass(solution(F.FIXTURE_LIBRARY[name]), table));
  }

  // Each entry: the faulty source, the table, and the 0-based rows that must fail.
  const cases: [string, string, VectorTable, number[]][] = [
    ["Not stuck at one", F.NOT_STUCK_AT_ONE, NOT, [1]],
    ["And without its inverter (a Nand)", F.AND_WITHOUT_INVERTER, AND, [0, 1, 2, 3]],
    ["Xor built as Or", F.XOR_IS_OR, XOR, [3]],
    ["Mux ignoring sel", F.MUX_IGNORES_SEL, MUX, [3, 5]],           // sel = 1 and a != b: (0,1,1) = 3, (1,0,1) = 5
    ["Mux with swapped data", F.MUX_SWAPPED, MUX, [2, 3, 4, 5]],    // a != b: (0,1,0) (0,1,1) (1,0,0) (1,0,1)
    ["HalfAdder with carry = sum", F.HALF_ADDER_CARRY_IS_SUM, HALF, [1, 2, 3]],
  ];
  for (const [label, source, table, failing] of cases) {
    it(`${label}: fails rows ${failing.join(", ")}`, () => expectFailingRows(solution(source), table, failing));
  }

  it("Add4 with bit 2 ignoring its carry fails exactly the inputs whose carry into bit 2 is 1", () => {
    const expectedFailing: number[] = [];
    ADD4.rows.forEach((row, index) => {
      const carryIntoBit2 = (row.set.a % 4) + (row.set.b % 4) + row.set.cin >= 4;
      if (carryIntoBit2) expectedFailing.push(index);
    });
    const result = runVectors(solution(F.ADD4_BIT2_IGNORES_CARRY), ADD4, { maxFailures: 1000 });
    expect(result.failures.map(r => r.index)).toEqual(expectedFailing);
    expect(result.failedRows).toBe(expectedFailing.length);
    for (const row of result.failures) expect(row.mismatches.map(m => m.pin)).toEqual(["out"]); // cout is still right
    for (const row of result.failures) expect(row.mismatches[0].diffBits).toEqual([2]);
  });

  it("Add4 with sum bits 1 and 2 swapped fails exactly where those bits of the true sum differ", () => {
    const expectedFailing: number[] = [];
    ADD4.rows.forEach((row, index) => {
      const sum = (row.set.a + row.set.b + row.set.cin) % 16;
      if (Math.floor(sum / 2) % 2 !== Math.floor(sum / 4) % 2) expectedFailing.push(index);
    });
    const result = runVectors(solution(F.ADD4_SWAPPED_SUM_BITS), ADD4, { maxFailures: 1000 });
    expect(result.failures.map(r => r.index)).toEqual(expectedFailing);
    for (const row of result.failures) expect(row.mismatches[0].diffBits).toEqual([1, 2]);
  });

  it("clocked faults: a Bit that answers one cycle late, and a Bit that never loads", () => {
    const late = runVectors(solution(F.BIT_ONE_CYCLE_LATE), bitTable());
    expect(late.failures.map(r => r.index)).toEqual([0, 1, 4]);       // expected [1,0,0,0,1,1], shown [0,1,0,0,0,1]
    expect(late.rows.map(r => r.actual.out)).toEqual([0, 1, 0, 0, 0, 1]);
    const never = runVectors(solution(F.BIT_NEVER_LOADS), bitTable());
    expect(never.failures.map(r => r.index)).toEqual([0, 4, 5]);      // always 0, wrong whenever 1 is expected
    expect(never.rows.map(r => r.actual.out)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(runVectors(solution(F.BIT), bitTable()).passed).toBe(true);
  });

  it("clocked fault: a counter that ignores its reset input", () => {
    let count = 0;
    const table = tableFromOracle({
      inputs: [bit("reset")], outputs: [bus("out", 4)], mode: "directed", clocked: true,
      vectors: [0, 0, 0, 1, 0, 0].map(reset => ({ reset })),
      oracle: v => { count = v.reset === 1 ? 0 : (count + 1) % 16; return { out: count }; },
    });
    expect(table.rows.map(r => r.expect.out)).toEqual([1, 2, 3, 0, 1, 2]);
    expect(runVectors(solution(F.COUNTER4), table).passed).toBe(true);
    const noReset = F.COUNTER4.replace("Not(in=reset, out=run);", "Not(in=false, out=run);");
    expect(noReset).not.toBe(F.COUNTER4);
    const faulty = runVectors(solution(noReset, { Counter4: noReset }), table);
    expect(faulty.passed).toBe(false);
    expect(faulty.failures.map(r => r.index)).toEqual([3, 4, 5]);     // from the reset row on the count is off by the missed reset
  });
});

describe("runVectors: faulty chips fail on exactly the rows a hand count predicts", () => {
  // Each entry: the faulty source, the table, and the 0-based rows that must fail.
  const cases: [string, string, VectorTable, number[]][] = [
    ["Imply stuck at one", C.IMPLY_STUCK_AT_ONE, IMPLY, [2]],
    ["Imply with one inverter too many", C.IMPLY_INVERTED, IMPLY, [0, 1, 2, 3]],
    ["Imply with a and b exchanged", C.IMPLY_BACKWARDS, IMPLY, [1, 2]],
    ["Guard ignoring en", C.GUARD_IGNORES_EN, GUARD, [5]],              // a = 1, b = 0, en = 1
    ["Order with under = over", C.ORDER_UNDER_IS_OVER, ORDER, [1, 2]],
  ];
  for (const [label, source, table, failing] of cases) {
    it(`${label}: fails ${failing.length === 1 ? "row" : "rows"} ${failing.join(", ")}`, () => expectFailingRows(build(source), table, failing));
  }

  it("Sub4 with bit 2 ignoring its borrow fails exactly the inputs whose borrow into bit 2 is 1", () => {
    const expectedFailing: number[] = [];
    SUB4.rows.forEach((row, index) => {
      const borrowIntoBit2 = (row.set.a % 4) - (row.set.b % 4) - row.set.bin < 0;
      if (borrowIntoBit2) expectedFailing.push(index);
    });
    const result = runVectors(build(C.SUB4_BIT2_IGNORES_BORROW), SUB4, { maxFailures: 1000 });
    expect(result.failures.map(r => r.index)).toEqual(expectedFailing);
    expect(result.failedRows).toBe(expectedFailing.length);
    for (const row of result.failures) expect(row.mismatches.map(m => m.pin)).toEqual(["out"]); // bout is still right
    for (const row of result.failures) expect(row.mismatches[0].diffBits).toEqual([2]);
  });

  it("Sub4 with result bits 1 and 2 swapped fails exactly where those bits of the true result differ", () => {
    const expectedFailing: number[] = [];
    SUB4.rows.forEach((row, index) => {
      const left = (row.set.a - row.set.b - row.set.bin + 32) % 16;
      if (Math.floor(left / 2) % 2 !== Math.floor(left / 4) % 2) expectedFailing.push(index);
    });
    const result = runVectors(build(C.SUB4_SWAPPED_BITS), SUB4, { maxFailures: 1000 });
    expect(result.failures.map(r => r.index)).toEqual(expectedFailing);
    for (const row of result.failures) expect(row.mismatches[0].diffBits).toEqual([1, 2]);
  });

  it("clocked faults: a Sticky that answers one cycle late, and a Sticky that never sets", () => {
    const late = runVectors(build(C.STICKY_ONE_CYCLE_LATE), stickyTable());
    expect(late.failures.map(r => r.index)).toEqual([0, 2, 4, 5]);    // expected [1,1,0,0,1,0], shown [0,1,1,0,0,1]
    expect(late.rows.map(r => r.actual.out)).toEqual([0, 1, 1, 0, 0, 1]);
    const never = runVectors(build(C.STICKY_NEVER_SETS), stickyTable());
    expect(never.failures.map(r => r.index)).toEqual([0, 1, 4]);      // always 0, wrong whenever 1 is expected
    expect(never.rows.map(r => r.actual.out)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(runVectors(chip("Sticky"), stickyTable()).passed).toBe(true);
  });

  it("clocked fault: a counter that ignores its restart input", () => {
    let count = 0;
    const table = tableFromOracle({
      inputs: [bit("restart")], outputs: [bus("out", 4)], mode: "directed", clocked: true,
      vectors: [0, 0, 0, 1, 0, 0].map(restart => ({ restart })),
      oracle: v => { count = v.restart === 1 ? 0 : (count + 15) % 16; return { out: count }; },
    });
    expect(table.rows.map(r => r.expect.out)).toEqual([15, 14, 13, 0, 15, 14]);
    expect(runVectors(chip("Down4"), table).passed).toBe(true);
    expect(C.DOWN4_IGNORES_RESTART).not.toBe(C.DOWN4);
    const faulty = runVectors(build(C.DOWN4_IGNORES_RESTART), table);
    expect(faulty.passed).toBe(false);
    expect(faulty.failures.map(r => r.index)).toEqual([3, 4, 5]);     // from the restart row on the count is off by the missed restart
  });
});

describe("runVectors: what a failing row carries", () => {
  it("lists inputs, expected and actual, binary and decimal, and the differing bits", () => {
    const result = runVectors(build(C.SUB4_SWAPPED_BITS), SUB4);
    const row = result.failures[0];
    expect(row.index).toBe(5);                              // a = 0, b = 2, bin = 1
    expect(row.step).toBe("eval");
    expect(row.inputs).toEqual({ a: 0, b: 2, bin: 1 });
    expect(row.expected).toEqual({ out: 13, bout: 1 });     // 0 - 2 - 1 = -3 = 13 - 16
    expect(row.actual).toEqual({ out: 11, bout: 1 });       // bits 1 and 2 swapped: 1101 -> 1011
    expect(row.mismatches).toHaveLength(1);
    expect(row.mismatches[0]).toEqual({
      pin: "out", width: 4, expected: 13, actual: 11, expectedBin: "1101", actualBin: "1011",
      expectedDec: 13, actualDec: 11, expectedSigned: -3, actualSigned: -5, diffBits: [1, 2],
    });
    expect(row.causes).toEqual(['Bits 1 and 2 of "out" look swapped. Check which bit of each part is wired to which output bit.']);
    expect(row.error).toBeUndefined();
  });

  it("shows two's complement readings of a bus whose top bit is 1", () => {
    const result = runVectors(build(C.SUB4_BIT2_IGNORES_BORROW), SUB4);
    const row = result.failures.find(r => r.index === 1)!;            // a = 0, b = 0, bin = 1: 0 - 0 - 1 = -1
    expect(row.mismatches[0]).toMatchObject({ expectedBin: "1111", actualBin: "1011", expectedDec: 15, actualDec: 11, expectedSigned: -1, actualSigned: -5, diffBits: [2] });
  });

  it("explainMismatch writes the row in plain English", () => {
    const result = runVectors(build(C.SUB4_SWAPPED_BITS), SUB4, { maxFailures: 1000 });
    const explanation = explainMismatch(result.failures.find(r => r.index === 64)!, { a: 4, b: 4, bin: 1 }); // 2 - 0 - 0
    expect(explanation.title).toBe("Row 65 failed");
    expect(explanation.inputs).toEqual(["a = 0010 (2)", "b = 0000 (0)", "bin = 0"]);
    expect(explanation.pins).toEqual(["out: expected 0010 (2), got 0100 (4); bits 1..2 differ (bit 0 is the rightmost)"]);
    expect(explanation.text).toBe([
      "Row 65 failed",
      "Inputs: a = 0010 (2), b = 0000 (0), bin = 0",
      "out: expected 0010 (2), got 0100 (4); bits 1..2 differ (bit 0 is the rightmost)",
      'Likely cause: Bits 1 and 2 of "out" look swapped. Check which bit of each part is wired to which output bit.',
    ].join("\n"));

    const signed = explainMismatch(runVectors(build(C.SUB4_BIT2_IGNORES_BORROW), SUB4).failures.find(r => r.index === 1)!, { a: 4, b: 4, bin: 1 });
    expect(signed.pins[0]).toBe("out: expected 1111 (15, or -1 as a signed number), got 1011 (11, or -5 as a signed number); bit 2 differs (bit 0 is the rightmost)");

    const oneBit = explainMismatch(runVectors(build(C.IMPLY_STUCK_AT_ONE), IMPLY).failures[0], { a: 1, b: 1 });
    expect(oneBit.text).toBe([
      "Row 3 failed",
      "Inputs: a = 1, b = 0",
      "out: expected 0, got 1",
      'Likely cause: "out" was 1 in all 4 rows of this run, so it looks stuck. Look for an input wired to true, or a missing Not.',
    ].join("\n"));
  });

  it("explainMismatch names the step and the note of a clocked row, and shows a row error", () => {
    const result = runVectors(build(C.STICKY_ONE_CYCLE_LATE), stickyTable());
    const first = explainMismatch(result.failures[0]);
    expect(first.title).toBe("Row 1 failed (after step): supplied vector");
    expect(first.inputs).toEqual(["set = 1", "clear = 0"]);
    const withError = explainMismatch({ index: 0, step: "eval", inputs: { a: 3 }, mismatches: [], causes: [], error: 'Input "a" is 4 bits wide, so it takes 0 to 15, but got 16.' });
    expect(withError.text).toBe(['Row 1 failed', 'Input "a" is 4 bits wide, so it takes 0 to 15, but got 16.', "Inputs: a = 11 (3)"].join("\n"));
  });
});

describe("likely causes: patterns, and silence when there is no pattern", () => {
  const cause = (result: ReturnType<typeof runVectors>, row = 0): string[] => result.failures[row].causes;

  it("one-bit output stuck: Imply that always answers 1", () => {
    expect(cause(runVectors(build(C.IMPLY_STUCK_AT_ONE), IMPLY))).toEqual([
      '"out" was 1 in all 4 rows of this run, so it looks stuck. Look for an input wired to true, or a missing Not.',
    ]);
  });

  it("one-bit output inverted in every row: Imply with one inverter too many", () => {
    expect(cause(runVectors(build(C.IMPLY_INVERTED), IMPLY))).toEqual(['"out" was the opposite of the expected value in all 4 rows. Look for a missing or extra Not.']);
  });

  it("one-bit output that copies an input in every row: Guard ignoring en", () => {
    expect(cause(runVectors(build(C.GUARD_IGNORES_EN), GUARD))).toEqual([
      '"out" equalled the input "a" in all 8 rows, so the chip may be passing "a" straight through. Check the select or enable wiring.',
    ]);
  });

  it("two outputs that are copies of each other: Order with under wired to over", () => {
    expect(cause(runVectors(build(C.ORDER_UNDER_IS_OVER), ORDER))).toEqual([
      '"under" equals the output "over" in every row, although they should differ. The two outputs may be wired to the same signal.',
    ]);
  });

  it("a bus with one wrong lane, and a bus with two swapped lanes", () => {
    const one = runVectors(build(C.SUB4_BIT2_IGNORES_BORROW), SUB4);
    expect(cause(one)[0]).toBe('Only bit 2 of "out" is wrong (bit 0 is the rightmost). Look at the wiring of that single bit: its slice, its index or the part that produces it.');
    const swapped = runVectors(build(C.SUB4_SWAPPED_BITS), SUB4);
    expect(cause(swapped)).toEqual(['Bits 1 and 2 of "out" look swapped. Check which bit of each part is wired to which output bit.']);
  });

  it("a clocked output that is one cycle late in every row, and one that never changes", () => {
    const late = runVectors(build(C.STICKY_ONE_CYCLE_LATE), stickyTable());
    expect(late.failures).toHaveLength(4);
    for (const row of late.failures) {
      expect(row.causes).toEqual(['"out" shows, in every row, the value that was expected in the row before, so it looks one cycle late. A value may be passing through an extra flip-flop, or be sampled before it is ready.']);
    }
    const never = runVectors(build(C.STICKY_NEVER_SETS), stickyTable());
    expect(never.failures).toHaveLength(3);
    for (const row of never.failures) {
      expect(row.causes).toEqual(['"out" never changed in 6 rows, although the value it should hold did. Check that the load (enable) input reaches the storage and that nothing keeps feeding back the old value.']);
    }
  });

  it("says nothing when the pattern is not there: Imply with a and b exchanged", () => {
    const backwards = runVectors(build(C.IMPLY_BACKWARDS), IMPLY);
    expect(backwards.failures).toHaveLength(2);
    for (const row of backwards.failures) expect(row.causes).toEqual([]);
  });

  it("offers at most two causes per row", () => {
    for (const [source, table] of [[C.SUB4_BIT2_IGNORES_BORROW, SUB4], [C.SUB4_SWAPPED_BITS, SUB4], [C.GUARD_IGNORES_EN, GUARD], [C.IMPLY_INVERTED, IMPLY]] as const) {
      for (const row of runVectors(build(source), table).failures) expect(row.causes.length).toBeLessThanOrEqual(2);
    }
  });

  describeWithSolutions("the same for faulty copies of the course solutions", () => {
    it("names the cause of a stuck, an inverted, a copied and a doubled output, of wrong lanes and of clock faults", () => {
      expect(cause(runVectors(solution(F.NOT_STUCK_AT_ONE), NOT))).toEqual([
        '"out" was 1 in all 2 rows of this run, so it looks stuck. Look for an input wired to true, or a missing Not.',
      ]);
      expect(cause(runVectors(solution(F.AND_WITHOUT_INVERTER), AND))).toEqual(['"out" was the opposite of the expected value in all 4 rows. Look for a missing or extra Not.']);
      expect(cause(runVectors(solution(F.MUX_IGNORES_SEL), MUX))).toEqual([
        '"out" equalled the input "a" in all 8 rows, so the chip may be passing "a" straight through. Check the select or enable wiring.',
      ]);
      expect(cause(runVectors(solution(F.HALF_ADDER_CARRY_IS_SUM), HALF))).toEqual([
        '"carry" equals the output "sum" in every row, although they should differ. The two outputs may be wired to the same signal.',
      ]);
      expect(cause(runVectors(solution(F.ADD4_BIT2_IGNORES_CARRY), ADD4))[0]).toContain('Only bit 2 of "out" is wrong');
      expect(cause(runVectors(solution(F.ADD4_SWAPPED_SUM_BITS), ADD4))).toEqual(['Bits 1 and 2 of "out" look swapped. Check which bit of each part is wired to which output bit.']);
      for (const row of runVectors(solution(F.BIT_ONE_CYCLE_LATE), bitTable()).failures) expect(row.causes.map(c => c.includes("one cycle late"))).toEqual([true]);
      for (const row of runVectors(solution(F.BIT_NEVER_LOADS), bitTable()).failures) expect(row.causes.map(c => c.includes("never changed in 6 rows"))).toEqual([true]);
    });

    it("says nothing when the pattern is not there: Xor built as Or, Mux with swapped data", () => {
      expect(runVectors(solution(F.XOR_IS_OR), XOR).failures[0].causes).toEqual([]);
      for (const row of runVectors(solution(F.MUX_SWAPPED), MUX).failures) expect(row.causes).toEqual([]);
    });
  });

  describe("diagnoseMismatch on single values (hand-written bit patterns)", () => {
    const context = (width: number, over: Partial<CauseContext> = {}): CauseContext => {
      const history = newHistory();
      updateHistory(history, 1, 0, width); // one wrong row, nothing else known
      return { history, inputs: {}, inputWidths: {}, clocked: false, ...over };
    };
    const causesFor = (width: number, expected: number, actual: number, over: Partial<CauseContext> = {}): string[] =>
      diagnoseMismatch(buildMismatch("out", width, expected, actual), context(width, over));

    it("every bit inverted", () => {
      expect(causesFor(4, 0b0101, 0b1010)[0]).toBe('Every bit of "out" is the opposite of what is expected. Look for a missing or extra inverter (Not).');
    });
    it("shifted one place left or right", () => {
      expect(causesFor(8, 0b00101100, 0b01011000)[0]).toContain("shifted one bit to the left");
      expect(causesFor(8, 0b01011000, 0b00101100)[0]).toContain("shifted one bit to the right");
    });
    it("a block of ones that moved one place differs in two bits, so it is reported as swapped bits, not a shift", () => {
      // 00011000 -> 00110000 differ only at bits 3 and 5, which is also what two swapped bits look like.
      expect(causesFor(8, 0b00011000, 0b00110000)[0]).toContain("Bits 3 and 5");
    });
    it("a lone expected bit that moved is not called a shift", () => {
      const causes = causesFor(8, 0b00000100, 0b00001000);
      expect(causes.some(c => c.includes("shifted"))).toBe(false);
    });
    it("rotated left, bits reversed, bytes swapped", () => {
      expect(causesFor(8, 0b10110000, 0b01100001)[0]).toContain("rotated left by one bit");
      expect(causesFor(8, 0b00001101, 0b10110000)[0]).toContain("in reverse order");
      expect(causesFor(16, 0x12ab, 0xab12)[0]).toContain("two bytes swapped");
    });
    it("one more or one less than expected", () => {
      expect(causesFor(8, 100, 101)[0]).toBe('"out" is one more than expected. Check the carry-in, the increment, or an off-by-one in a carry chain.');
      expect(causesFor(8, 100, 99)[0]).toBe('"out" is one less than expected. Check the carry-in, the increment, or an off-by-one in a carry chain.');
    });
    it("a bus that equals an input: needs a non-zero value of 8 or more bits in one row, or every failing row", () => {
      const inputs = { sel: 3, data: 0xbeef };
      const widths = { sel: 2, data: 16 };
      expect(causesFor(16, 0x1234, 0xbeef, { inputs, inputWidths: widths })[0]).toContain('equals the input "data" in this row');
      expect(causesFor(4, 5, 0, { inputs: { a: 0 }, inputWidths: { a: 4 } }).some(c => c.includes("straight through"))).toBe(false); // 0 matches by luck
      const history = newHistory();
      updateHistory(history, 6, 1, 4);
      updateHistory(history, 7, 2, 4);
      const withRuns = diagnoseMismatch(buildMismatch("out", 4, 2, 7), { history, inputs: { a: 7 }, inputWidths: { a: 4 }, clocked: false, copiesInputs: ["a"] });
      expect(withRuns[0]).toBe('"out" equalled the input "a" in all 2 failing rows, so the chip may be passing "a" straight through. Check the select or enable wiring.');
    });
    it("a bus that is stuck at 0 or all ones in every row", () => {
      const zeros = newHistory();
      for (const expected of [5, 6, 7]) updateHistory(zeros, 0, expected, 4);
      expect(diagnoseMismatch(buildMismatch("out", 4, 7, 0), { history: zeros, inputs: {}, inputWidths: {}, clocked: false })[0])
        .toBe('"out" was 0 in all 3 rows of this run, so it looks stuck at 0. Look for an input wired to false, or a part output that is never used.');
      const ones = newHistory();
      for (const expected of [5, 6, 7]) updateHistory(ones, 15, expected, 4);
      expect(diagnoseMismatch(buildMismatch("out", 4, 7, 15), { history: ones, inputs: {}, inputWidths: {}, clocked: false })[0])
        .toBe('"out" was all ones (15) in all 3 rows of this run, so it looks stuck. Look for an input wired to true, or a missing Not.');
    });
    it("a bus that kept the value of the previous row while the expected value moved", () => {
      const history = newHistory();
      updateHistory(history, 3, 3, 4);
      updateHistory(history, 5, 5, 4);
      updateHistory(history, 5, 9, 4);   // wrong: still 5 although 9 is expected
      updateHistory(history, 1, 1, 4);   // keeps the history from being constant
      // Diagnose the third row: previous actual 5, previous expected 5.
      const snapshot = { ...history, prevActual: 5, prevExpected: 5 };
      const causes = diagnoseMismatch(buildMismatch("out", 4, 9, 5), { history: snapshot, inputs: {}, inputWidths: {}, clocked: false });
      expect(causes.some(c => c.includes("did not change from the previous row"))).toBe(true);
    });
  });
});

describe("runVectors: table and row problems are diagnostics, not crashes", () => {
  it("refuses a table whose input pin the chip does not have, and says what the chip has", () => {
    const table: VectorTable = { inputs: [bit("x")], outputs: [bit("out")], clocked: false, coverage: "directed", rows: [{ set: { x: 1 }, expect: { out: 0 } }] };
    const result = runVectors(chip("Imply"), table);
    expect(result.passed).toBe(false);
    expect(result.complete).toBe(false);
    expect(result.rowsRun).toBe(0);
    expect(result.rows).toEqual([]);
    expect(result.diagnostics.find(d => d.code === "vectors.unknown-input")).toMatchObject({
      severity: "error", message: 'The test sets an input called "x", but Imply has no such input.',
      hint: "Imply has inputs: a, b. Keep the pin names the lesson asks for.",
    });
    expect(result.summary).toBe('The test could not run: The test sets an input called "x", but Imply has no such input.');
  });

  it("refuses an output the chip does not have, and a width that differs", () => {
    const missing = runVectors(chip("Imply"), { inputs: [bit("a")], outputs: [bit("y")], clocked: false, coverage: "directed", rows: [{ set: { a: 0 }, expect: { y: 1 } }] });
    expect(missing.diagnostics.map(d => d.code)).toContain("vectors.unknown-output");
    expect(missing.diagnostics.find(d => d.code === "vectors.unknown-output")!.message).toBe('The test checks an output called "y", but Imply has no such output.');
    const inWidth = runVectors(chip("Imply"), { inputs: [bus("a", 4)], outputs: [bit("out")], clocked: false, coverage: "directed", rows: [{ set: { a: 0 }, expect: { out: 1 } }] });
    expect(inWidth.diagnostics.find(d => d.code === "vectors.width-mismatch")).toMatchObject({
      message: 'Input "a" is 4 bits wide in the test but 1 in your chip.', hint: "Declare it as a[4] in the IN list.",
    });
    const outWidth = runVectors(chip("Sub4"), { inputs: SUB4.inputs, outputs: [bus("out", 8), bit("bout")], clocked: false, coverage: "directed", rows: [] });
    expect(outWidth.diagnostics.find(d => d.code === "vectors.width-mismatch")).toMatchObject({
      message: 'Output "out" is 8 bits wide in the test but 4 in your chip.', hint: "Declare it as out[8] in the OUT list.",
    });
  });

  it("warns, and still runs, about chip pins the test never mentions", () => {
    const table: VectorTable = { inputs: [bit("a"), bit("b")], outputs: [bit("out")], clocked: false, coverage: "directed", rows: [{ set: { a: 1, b: 1 }, expect: { out: 1 } }] };
    const result = runVectors(chip("Guard"), table); // Guard also has en
    expect(result.diagnostics.map(d => [d.severity, d.code])).toEqual([["warning", "vectors.unused-input"]]);
    expect(result.diagnostics[0].message).toBe('Your chip has an input "en" that the test never sets, so it stays 0.');
    expect(result.rowsRun).toBe(1);
    expect(result.passed).toBe(true);
    const unchecked = runVectors(chip("Order"), { inputs: ORDER.inputs, outputs: [bit("over")], clocked: false, coverage: "directed", rows: [{ set: { a: 1, b: 1 }, expect: { over: 0 } }] });
    expect(unchecked.diagnostics.map(d => d.code)).toEqual(["vectors.unchecked-output"]);
    expect(unchecked.diagnostics[0].message).toBe('Your chip has an output "under" that the test does not check.');
  });

  it("a value that does not fit its pin fails only that row, with the machine's own explanation", () => {
    const table: VectorTable = {
      inputs: [bus("a", 4), bus("b", 4), bit("bin")], outputs: [bus("out", 4), bit("bout")], clocked: false, coverage: "directed",
      rows: [
        { set: { a: 5, b: 2, bin: 0 }, expect: { out: 3, bout: 0 } },
        { set: { a: 16 }, expect: { out: 3 } },
        { set: { a: 1.5 }, expect: { out: 3 } },
        { set: { a: 0, b: 1 }, expect: { out: 15, bout: 1 } },
      ],
    };
    const result = runVectors(chip("Sub4"), table);
    expect(result.rowsRun).toBe(4);
    expect(result.rows.map(r => r.passed)).toEqual([true, false, false, true]);
    expect(result.rows[1].error).toContain('Input "a" is 4 bits wide, so it takes 0 to 15, but got 16.');
    expect(result.rows[2].error).toContain("needs a whole number");
    expect(result.passed).toBe(false);
  });

  it("a row that expects an unknown pin or a value that cannot fit is reported on that row", () => {
    const table: VectorTable = { inputs: [bit("a"), bit("b")], outputs: [bit("out")], clocked: false, coverage: "directed", rows: [
      { set: { a: 0 }, expect: { zzz: 1 } },
      { set: { a: 0 }, expect: { out: 99 } },
      { set: { a: 0 }, expect: { out: -1 } },
    ] };
    const result = runVectors(chip("Imply"), table);
    expect(result.rows[0].error).toBe('The row expects an output called "zzz", which is not one of the test\'s outputs.');
    expect(result.rows[1].error).toBe('The expected value 99 for "out" does not fit 1 bit.');
    expect(result.rows[2].error).toBe('The expected value -1 for "out" does not fit 1 bit.');
    expect(result.rows.every(r => !r.passed)).toBe(true);
  });

  it("stops at the time budget and says which rows were not checked", () => {
    const result = runVectors(chip("Imply"), IMPLY, { budgetMs: -1 });
    expect(result.timedOut).toBe(true);
    expect(result.complete).toBe(false);
    expect(result.passed).toBe(false);
    expect(result.rowsRun).toBe(0);
    expect(result.summary).toContain("0 of 4 rows passed before the run stopped (the -1 ms time budget ran out; the remaining rows were not checked).");
  });

  it("stopOnFailure ends the run at the first failing row and says so", () => {
    const upToTheFault: VectorTable = { ...IMPLY, coverage: "directed", rows: IMPLY.rows.slice(0, 3) };
    const failing = runVectors(build(C.IMPLY_STUCK_AT_ONE), upToTheFault, { stopOnFailure: true });
    expect(failing.failedRows).toBe(1);
    expect(failing.rowsRun).toBe(3);
    expect(failing.complete).toBe(true); // all three rows ran: the failure was the last row
    const first = runVectors(build(C.IMPLY_INVERTED), IMPLY, { stopOnFailure: true });
    expect(first.rowsRun).toBe(1);
    expect(first.complete).toBe(false);
    expect(first.passed).toBe(false);
    expect(first.summary).toContain("1 of 1 row failed; the first is row 1. The run stopped at the first failure.");
  });

  it("keeps counts complete when it keeps only some failures and rows", () => {
    const result = runVectors(build(C.SUB4_BIT2_IGNORES_BORROW), SUB4, { maxFailures: 2, maxRows: 3 });
    expect(result.failures).toHaveLength(2);
    expect(result.rows).toHaveLength(3);
    expect(result.rowsTruncated).toBe(true);
    expect(result.failedRows).toBe(256);      // of the 32 pairs (low bits of a, b, borrow in) 6 + 10 borrow from bit 2, each 16 times
    expect(result.rowsRun).toBe(512);
  });
});

describe("runVectors: how rows are applied", () => {
  it("an input that a row does not set keeps its value from the earlier row", () => {
    const table: VectorTable = { inputs: IMPLY.inputs, outputs: IMPLY.outputs, clocked: false, coverage: "directed", rows: [
      { set: { a: 1, b: 0 }, expect: { out: 0 } },
      { set: {}, expect: { out: 0 } },
      { set: { b: 1 }, expect: { out: 1 } },
      { set: { b: 0 }, expect: { out: 0 } },
      { set: { a: 0 }, expect: { out: 1 } },
    ] };
    expect(runVectors(chip("Imply"), table).passed).toBe(true);
  });

  it("always starts from power-up, so the machine's earlier history cannot change a result", () => {
    const dirty = chip("Down4");
    for (let i = 0; i < 7; i++) dirty.step();
    expect(dirty.get("out")).toBe(9);
    let count = 0;
    const table = tableFromOracle({
      inputs: [bit("restart")], outputs: [bus("out", 4)], mode: "directed", clocked: true,
      vectors: [{ restart: 0 }, { restart: 0 }, { restart: 1 }],
      oracle: v => { count = v.restart === 1 ? 0 : (count + 15) % 16; return { out: count }; },
    });
    expect(table.rows.map(r => r.expect.out)).toEqual([15, 14, 0]);
    expect(runVectors(dirty, table).passed).toBe(true);
    expect(runVectors(dirty, table).passed).toBe(true); // and twice in a row
  });

  it("explicit tick and tock rows show what the clock phase shows", () => {
    const toggle = chip("Toggle");
    const table: VectorTable = { inputs: [], outputs: [bit("out")], clocked: true, coverage: "directed", rows: [
      { set: {}, step: "tick", expect: { out: 0 } },  // still the old value
      { set: {}, step: "tock", expect: { out: 1 } },
      { set: {}, step: "tick", expect: { out: 1 } },
      { set: {}, step: "tock", expect: { out: 0 } },
      { set: {}, step: "eval", expect: { out: 0 } },  // settling again changes nothing
      { set: {}, step: "step", expect: { out: 1 } },
    ] };
    const result = runVectors(toggle, table);
    expect(result.rows.map(r => r.actual.out)).toEqual([0, 1, 1, 0, 0, 1]);
    expect(result.passed).toBe(true);
    expect(result.rows.map(r => r.step)).toEqual(["tick", "tock", "tick", "tock", "eval", "step"]);
  });

  it("a shift register table (hand-derived): each stage shows the input one cycle later than the stage before", () => {
    // Input stream 1 0 1 1 0; out[0] is the newest bit. After step k, out = bits of the last 4 inputs, newest first.
    const stream = [1, 0, 1, 1, 0];
    const outputs = [0b0001, 0b0010, 0b0101, 0b1011, 0b0110];
    const table: VectorTable = {
      inputs: [bit("in")], outputs: [bus("out", 4)], clocked: true, coverage: "directed",
      rows: stream.map((value, i) => ({ set: { in: value }, expect: { out: outputs[i] } })),
    };
    expect(runVectors(chip("ShiftRegister4"), table).passed).toBe(true);
  });

  it("two runs give the same result (apart from the elapsed time)", () => {
    const run = () => { const r = runVectors(build(C.SUB4_SWAPPED_BITS), SUB4); return JSON.stringify({ ...r, elapsedMs: 0 }); };
    expect(run()).toBe(run());
  });

  it("a table built from an oracle for a chip with a built-in part works the same way", () => {
    const machine = Machine.build("CHIP W { IN a[16], b[16]; OUT out[16]; PARTS: Add16(a=a, b=b, out=out); }", makeLibrary({})).machine!;
    const table = tableFromOracle({ inputs: [bus("a", 16), bus("b", 16)], outputs: [bus("out", 16)], mode: "seeded-random", seed: 3, count: 300, oracle: v => ({ out: (v.a + v.b) % 65536 }) });
    const result = runVectors(machine, table);
    expect(result.passed).toBe(true);
    expect(result.coverage).toBe("seeded-random");
    expect(result.summary).toContain("Seeded random: 300 vectors (seed 3)");
  });
});
