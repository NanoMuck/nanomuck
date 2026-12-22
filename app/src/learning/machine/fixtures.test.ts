import { describe, expect, it } from "vitest";
import { ASM_SOLUTIONS, describeWithSolutions } from "../testSolutions";
import { assemble } from "./assembler";
import { HackComputer } from "./cpu";
import { KEYBOARD_ADDRESS } from "./memory";
import { PROGRAM_FAMILIES, SCRATCH_FIRST, SCRATCH_LAST, type ProgramFamily, type TestProgram } from "./programFamilies";
import { runAssembly, type ProgramTest } from "./programs";
import { TEST_PROGRAMS } from "./testPrograms";

// Two sets of programs: the four made-up ones of testPrograms.ts, which are always there, and the fourteen that
// solve exercises, which are not part of the public source. The groups that need one of the fourteen are written
// with describeWithSolutions. What the fourteen must do (programFamilies.ts) is always there and always checked.

// put together here, so that this file does not hold the mark it looks for
const MARKER = `// ${["SB", "FIXTURE", "DO", "NOT", "SHIP"].join("-")}`;

const named = (programs: readonly TestProgram[], name: string): TestProgram => {
  const program = programs.find((p) => p.name === name);
  if (program === undefined) throw new Error(`no program named ${name}`);
  return program;
};
/** One of the fourteen. Its source is empty where the solutions are not there, its test family always works. */
const byName = (name: string): TestProgram => named(ASM_SOLUTIONS, name);
/** One of the four made-up programs. */
const madeUp = (name: string): TestProgram => named(TEST_PROGRAMS, name);
const ALL_FAMILIES: readonly ProgramFamily[] = [...PROGRAM_FAMILIES, ...TEST_PROGRAMS];

/** The expected RAM of the case with this label (hand-derived literals are compared against it). */
function expectedOf(fixture: ProgramFamily, label: string): Record<number, number> {
  const found = fixture.family(1).find((c) => c.label === label);
  if (found === undefined) throw new Error(`${fixture.name} has no case "${label}"; labels: ${fixture.family(1).map((c) => c.label).slice(0, 12).join(" | ")}`);
  return found.test.expect.ram ?? {};
}

/** The program assembles with no error and no warning, and is a real program (not empty). */
function expectAssembles(program: TestProgram): void {
  const result = assemble(program.source);
  expect(result.diagnostics, program.name).toEqual([]);
  expect(result.ok, program.name).toBe(true);
  expect(result.words.length, program.name).toBeGreaterThan(6);
  expect(program.description.length, program.name).toBeGreaterThan(10);
}

describe("program families: count and hygiene", () => {
  it("there are at least 12 families for programs that solve exercises, with the twelve required kinds present, and all names are unique", () => {
    expect(PROGRAM_FAMILIES.length).toBeGreaterThanOrEqual(12);
    const names = ALL_FAMILIES.map((f) => f.name);
    expect(new Set(names).size).toBe(names.length);
    for (const required of [
      "add_cells", "max_of_two", "sum_to_n", "multiply_by_adding", "absolute_value", "countdown_fill",
      "copy_array", "count_set_bits", "swap_cells", "fill_while_key", "clear_screen", "min_of_array",
    ]) expect(names, required).toContain(required);
  });

  it("every made-up program assembles with no error and no warning, and is a real program (not empty)", () => {
    expect(TEST_PROGRAMS).toHaveLength(4);
    for (const program of TEST_PROGRAMS) expectAssembles(program);
  });

  it("each family has plenty of cases, is deterministic for a seed, and different seeds give different random cases", () => {
    for (const fixture of ALL_FAMILIES) {
      const screen = fixture.name === "fill_while_key" || fixture.name === "clear_screen";
      const first = fixture.family(1);
      expect(first.length, fixture.name).toBeGreaterThanOrEqual(screen ? 7 : TEST_PROGRAMS.some((p) => p.name === fixture.name) ? 12 : 20);
      expect(JSON.stringify(fixture.family(5)), `${fixture.name} deterministic`).toBe(JSON.stringify(fixture.family(5)));
      expect(new Set(first.map((c) => c.label)).size, `${fixture.name} labels`).toBeGreaterThan(Math.floor(first.length / 2));
    }
    // programs with random inputs really vary with the seed
    for (const name of ["add_cells", "max_of_two", "multiply_by_adding", "copy_array", "min_of_array", "count_set_bits"]) {
      expect(JSON.stringify(byName(name).family(1)), name).not.toBe(JSON.stringify(byName(name).family(2)));
    }
    for (const program of TEST_PROGRAMS) expect(JSON.stringify(program.family(1)), program.name).not.toBe(JSON.stringify(program.family(2)));
  });
});

describeWithSolutions("asm fixtures: marker and assembly", () => {
  it("every .asm fixture starts with the exact marker line", () => {
    for (const fixture of ASM_SOLUTIONS) expect(fixture.source.split(/\r?\n/)[0], fixture.name).toBe(MARKER);
  });

  it("every program assembles with no error and no warning, and is a real program (not empty)", () => {
    for (const fixture of ASM_SOLUTIONS) expectAssembles(fixture);
  });
});

/** One test for each program: it passes every case of its family, and it ends (or never ends) as it should. */
function testsOfWholeFamilies(programs: readonly TestProgram[]): void {
  const report: string[] = [];

  for (const fixture of programs) {
    it(`${fixture.name}: ${fixture.description}`, () => {
      let maxCycles = 0;
      let budget = 0;
      let cases = 0;
      for (const seed of [20240101, 7]) {
        for (const c of fixture.family(seed)) {
          const result = runAssembly(fixture.source, c.test);
          if (!result.passed) throw new Error(`${fixture.name} [seed ${seed}] ${c.label}: ${result.summary}`);
          cases++;
          maxCycles = Math.max(maxCycles, result.cycles);
          budget = c.test.run.maxCycles;
          if (fixture.halts) {
            expect(result.halted, `${fixture.name} ${c.label}`).toBe(true);
            expect(result.stopReason, `${fixture.name} ${c.label}`).toBe("halted");
            // the cycle budget is generous, not borderline
            expect(result.cycles, `${fixture.name} ${c.label}`).toBeLessThan(c.test.run.maxCycles * 0.85);
          } else {
            expect(result.timedOut, `${fixture.name} ${c.label}`).toBe(false);
            expect(result.halted, `${fixture.name} ${c.label}`).toBe(false);
            expect(result.ranOffEnd, `${fixture.name} ${c.label}`).toBe(false);
          }
        }
      }
      report.push(`${fixture.name.padEnd(20)} ${String(cases).padStart(3)} cases, most cycles ${String(maxCycles).padStart(6)} (budget ${budget})`);
    });
  }

  it("prints a summary (visible with --silent=false)", () => {
    console.info(`asm program families:\n${report.join("\n")}`);
    expect(report).toHaveLength(programs.length);
  });
}

describe("made-up programs: every program passes its whole family on the emulator", () => testsOfWholeFamilies(TEST_PROGRAMS));
describeWithSolutions("asm fixtures: every program passes its whole family on the emulator", () => testsOfWholeFamilies(ASM_SOLUTIONS));

describe("program families: the oracles agree with hand-derived values", () => {
  it("common_divisor: 12 and 18 -> 6, 270 and 192 -> 6, 13 and 21 -> 1, 30000 and 20000 -> 10000", () => {
    const program = madeUp("common_divisor");
    expect(expectedOf(program, "a=12 b=18")[12]).toBe(6);
    expect(expectedOf(program, "a=18 b=12")[12]).toBe(6);
    expect(expectedOf(program, "a=270 b=192")[12]).toBe(6); // 270 = 6 x 45, 192 = 6 x 32
    expect(expectedOf(program, "a=13 b=21")[12]).toBe(1);
    expect(expectedOf(program, "a=30000 b=20000")[12]).toBe(10000);
  });

  it("running_totals, screen_stripe and key_tally: first, last and neighbouring cells", () => {
    for (const c of madeUp("running_totals").family(1)) {
      const { setup, expect: after } = c.test;
      const n = Math.max((((setup.ram?.[10] ?? 0) + 98304) % 65536) - 32768, 0); // the signed count
      const base = setup.ram?.[11] ?? 0;
      let total = 0;
      for (let i = 0; i < n; i++) total = (total + (setup.ram?.[base + i] ?? 0)) % 65536;
      if (n > 0) expect(after.ram?.[base + n - 1], c.label).toBe(total);
      expect([after.ram?.[base - 1], after.ram?.[base + n]], c.label).toEqual([0xbeef, 0xbeef]);
    }
    const stripe = expectedOf(madeUp("screen_stripe"), "column 31, screen 2");
    expect([stripe[16384 + 31], stripe[16384 + 63], stripe[24575]]).toEqual([0xffff, 0xffff, 0xffff]);
    expect(Object.values(expectedOf(madeUp("screen_stripe"), "column 0, screen 1")).filter((value) => value === 0xffff)).toHaveLength(256);
    // the tally is stored in the 6th instruction of each pass of 8: 805 = 100 x 8 + 5 cycles count 100 times, 806 once more
    expect(expectedOf(madeUp("key_tally"), "key 65, 5 cycles from 0")).toMatchObject({ 11: 0, 12: 0 });
    expect(expectedOf(madeUp("key_tally"), "key 65, 6 cycles from 0")).toMatchObject({ 11: 0, 12: 1 });
    expect(expectedOf(madeUp("key_tally"), "key 0, 805 cycles from 0")).toMatchObject({ 11: 100, 12: 0 });
    expect(expectedOf(madeUp("key_tally"), "key 65, 806 cycles from 65534")).toMatchObject({ 11: 65534, 12: 99 }); // 65534 + 101 = 65635
  });

  it("add_cells: 0xFFFF + 1 wraps to 0; 0x8000 + 0x8000 wraps to 0; 12345 + 54321 = 66666 - 65536 = 1130", () => {
    const fixture = byName("add_cells");
    expect(expectedOf(fixture, "a=65535 b=1")[12]).toBe(0);
    expect(expectedOf(fixture, "a=32768 b=32768")[12]).toBe(0);
    expect(expectedOf(fixture, "a=12345 b=54321")[12]).toBe(1130);
    expect(expectedOf(fixture, "a=32767 b=1")[12]).toBe(32768);
  });

  it("max_of_two: 32767 beats -32768 in either order, negatives compare as signed", () => {
    const fixture = byName("max_of_two");
    expect(expectedOf(fixture, "a=32767 b=-32768")[12]).toBe(32767);
    expect(expectedOf(fixture, "a=-32768 b=32767")[12]).toBe(32767);
    expect(expectedOf(fixture, "a=-100 b=-200")[12]).toBe(65436); // -100
    expect(expectedOf(fixture, "a=-1 b=0")[12]).toBe(0);
    expect(expectedOf(fixture, "a=-5 b=-5")[12]).toBe(65531);
  });

  it("sum_to_n: 10 -> 55, 255 -> 32640, 0 and negatives -> 0", () => {
    const fixture = byName("sum_to_n");
    expect(expectedOf(fixture, "n=10")[11]).toBe(55);
    expect(expectedOf(fixture, "n=255")[11]).toBe(32640);
    expect(expectedOf(fixture, "n=0")[11]).toBe(0);
    expect(expectedOf(fixture, "n=-100")[11]).toBe(0);
  });

  it("multiply_by_adding: 200 x 65535 = 13107000 = 199 x 65536 + 65336; a negative count gives 0", () => {
    const fixture = byName("multiply_by_adding");
    expect(expectedOf(fixture, "n=200 m=65535")[12]).toBe(65336);
    expect(expectedOf(fixture, "n=5 m=3")[12]).toBe(15);
    expect(expectedOf(fixture, "n=-1 m=3")[12]).toBe(0);
    expect(expectedOf(fixture, "n=2 m=32768")[12]).toBe(0);
  });

  it("absolute_value, sign_of, count_set_bits and fibonacci", () => {
    expect(expectedOf(byName("absolute_value"), "x=-32768")[11]).toBe(32768);
    expect(expectedOf(byName("absolute_value"), "x=-100")[11]).toBe(100);
    expect(expectedOf(byName("sign_of"), "x=-100")[11]).toBe(65535);
    expect(expectedOf(byName("sign_of"), "x=0")[11]).toBe(0);
    expect(expectedOf(byName("sign_of"), "x=32767")[11]).toBe(1);
    expect(expectedOf(byName("count_set_bits"), "x=21845")[11]).toBe(8); // 0x5555
    expect(expectedOf(byName("count_set_bits"), "x=65535")[11]).toBe(16);
    expect(expectedOf(byName("count_set_bits"), "x=4660")[11]).toBe(5); // 0x1234 = 0001 0010 0011 0100
    expect(expectedOf(byName("fibonacci"), "n=23")[11]).toBe(28657);
    expect(expectedOf(byName("fibonacci"), "n=10")[11]).toBe(55);
    expect(expectedOf(byName("fibonacci"), "n=1")[11]).toBe(1);
    expect(expectedOf(byName("fibonacci"), "n=0")[11]).toBe(0);
    expect(expectedOf(byName("fibonacci"), "n=-3")[11]).toBe(0);
  });

  it("countdown_fill: n=3 writes 3, 2, 1 at 100..102 and leaves 103 and 99 alone (they start as 0xBEEF)", () => {
    const expected = expectedOf(byName("countdown_fill"), "n=3");
    expect([expected[100], expected[101], expected[102], expected[103], expected[99]]).toEqual([3, 2, 1, 0xbeef, 0xbeef]);
    expect(expectedOf(byName("countdown_fill"), "n=-1")[100]).toBe(0xbeef); // nothing is written for n <= 0
    expect(byName("countdown_fill").family(1).find((c) => c.label === "n=3")?.test.setup.ram?.[101]).toBe(0xbeef);
  });

  it("output cells start as 0xBEEF so that a program that never writes its result cannot pass", () => {
    for (const [name, cell] of [["add_cells", 12], ["max_of_two", 12], ["multiply_by_adding", 12], ["sum_to_n", 11], ["absolute_value", 11], ["sign_of", 11], ["count_set_bits", 11], ["fibonacci", 11], ["min_of_array", 12]] as const) {
      for (const c of byName(name).family(1)) expect(c.test.setup.ram?.[cell], `${name} ${c.label}`).toBe(0xbeef);
    }
  });

  it("min_of_array: [32767, -32768] has the minimum -32768 = 32768 as a word", () => {
    const fixture = byName("min_of_array");
    const cases = fixture.family(1);
    const found = cases.find((c) => c.label.startsWith("[32767, -32768] at "));
    expect(found).toBeDefined();
    expect(found?.test.expect.ram?.[12]).toBe(32768);
    expect(cases.find((c) => c.label.startsWith("[5, 4, 3, 2, 1] at "))?.test.expect.ram?.[12]).toBe(1);
  });

  it("the screen programs expect exactly 8192 screen words", () => {
    const fill = byName("fill_while_key").family(1)[0].test.expect.ram ?? {};
    expect(Object.keys(fill)).toHaveLength(8192);
    expect(new Set(Object.values(fill))).toEqual(new Set([0xffff]));
    expect(Math.min(...Object.keys(fill).map(Number))).toBe(16384);
    expect(Math.max(...Object.keys(fill).map(Number))).toBe(24575);
  });
});

/** Runs the whole seeded family; returns the labels of the failing cases. */
function failures(fixture: ProgramFamily, source: string, seed = 11): string[] {
  const assembled = assemble(source);
  if (!assembled.ok) throw new Error(`wrong program does not assemble: ${JSON.stringify(assembled.diagnostics)}`);
  return fixture.family(seed).filter((c) => !runAssembly(source, c.test).passed).map((c) => c.label);
}

describe("made-up programs: hand-written wrong programs are caught", () => {
  /** The program with one text replaced; the text must be there. */
  const damaged = (name: string, from: string, to: string): string => {
    const source = madeUp(name).source.replace(from, to);
    expect(source, `${name}: the text to replace is not in the program`).not.toBe(madeUp(name).source);
    return source;
  };

  it("common_divisor that stores the negative difference is caught whenever the second number is the larger one", () => {
    const failed = failures(madeUp("common_divisor"), damaged("common_divisor", "M=-D", "M=D"));
    expect(failed).toContain("a=12 b=18");
    expect(failed).toContain("a=1 b=400");
    expect(failed).not.toContain("a=7 b=7");
    expect(failed).not.toContain("a=400 b=1"); // the second number never becomes the larger one on the way to 1
  });

  it("running_totals that forgets to write the sum back, and one that stops one word early, are caught", () => {
    const program = madeUp("running_totals");
    const counted = program.family(11).filter((c) => !/^n=(0|-3) /.test(c.label)).map((c) => c.label);
    expect(failures(program, damaged("running_totals", "@total\nMD=D+M", "@total\nM=D+M"))).toEqual(counted.filter((label) => !label.startsWith("n=1 ")));
    expect(failures(program, damaged("running_totals", "D;JLE", "D-1;JLE")).length).toBeGreaterThan(5);
  });

  it("screen_stripe that paints one row too few is caught in every column", () => {
    const program = madeUp("screen_stripe");
    const failed = failures(program, damaged("screen_stripe", "@256", "@255"));
    expect(failed.length).toBeGreaterThan(8);
  });

  it("key_tally that mixes up the two tallies is caught as soon as it has counted once", () => {
    const failed = failures(madeUp("key_tally"), damaged("key_tally", "D;JEQ", "D;JNE"));
    expect(failed).toContain("key 0, 6 cycles from 0");
    expect(failed).toContain("key 65, 805 cycles from 0");
    expect(failed).not.toContain("key 65, 5 cycles from 0"); // nothing is counted in 5 cycles
  });

  it("a program that is right but never halts times out on a halting test", () => {
    const spins = damaged("running_totals", "(END)\n@END\n0;JMP", "(END)\n@spare\nM=M+1\n@END\n0;JMP");
    const result = runAssembly(spins, madeUp("running_totals").family(3)[0].test);
    expect(result.passed).toBe(false);
    expect(result.timedOut).toBe(true);
  });

  it("the classic max bug (subtract and test the sign, ignoring overflow) is caught by the mixed-sign edge pairs", () => {
    const naive = [
      "@10", "D=M", "@11", "D=D-M", "@PICK_A", "D;JGT", "@11", "D=M", "@STORE", "0;JMP",
      "(PICK_A)", "@10", "D=M", "(STORE)", "@12", "M=D", "(END)", "@END", "0;JMP",
    ].join("\n");
    const failed = failures(byName("max_of_two"), naive);
    expect(failed).toContain("a=32767 b=-32768");
    expect(failed).toContain("a=-32768 b=32767");
    expect(failed).not.toContain("a=5 b=5");
    expect(failed).not.toContain("a=100 b=200");
  });
});

describeWithSolutions("asm fixtures: hand-written wrong programs are caught", () => {
  it("the real programs have no failures (so the helper can be trusted)", () => {
    for (const name of ["add_cells", "max_of_two", "absolute_value", "min_of_array", "count_set_bits"]) {
      expect(failures(byName(name), byName(name).source), name).toEqual([]);
    }
  });

  it("add_cells that subtracts is caught", () => {
    const fixture = byName("add_cells");
    expect(failures(fixture, fixture.source.replace("D=D+M", "D=D-M")).length).toBeGreaterThan(20);
  });

  it("absolute_value that always negates, and one that forgets the store, are caught", () => {
    const fixture = byName("absolute_value");
    expect(failures(fixture, fixture.source.replace("D;JLT", "D;JGE")).length).toBeGreaterThan(10);
    expect(failures(fixture, fixture.source.replace("(STORE)\n@11\nM=D", "(STORE)\n@11\nM=0")).length).toBeGreaterThan(30);
  });

  it("min_of_array that starts from 0 instead of the first element is caught by all-positive arrays", () => {
    const fixture = byName("min_of_array");
    const startsAtZero = fixture.source.replace("A=D\nD=M\n@12\nM=D", "@12\nM=0");
    expect(startsAtZero).not.toBe(fixture.source);
    const failed = failures(fixture, startsAtZero);
    expect(failed.length).toBeGreaterThan(3);
    expect(failed.some((label) => label.startsWith("[1, 2, 3, 4, 5]"))).toBe(true);
  });

  it("count_set_bits that stops early (misses the top two bits) is caught by values with those bits set", () => {
    const fixture = byName("count_set_bits");
    // leaving the loop as soon as the mask reaches 0x4000 never counts bits 14 and 15
    const early = fixture.source.replace("(NEXT)\n@mask\nD=M\nM=D+M\nD=M\n@LOOP\nD;JNE", "(NEXT)\n@mask\nD=M\nM=D+M\nD=M\n@16384\nD=D-A\n@LOOP\nD;JNE");
    expect(early).not.toBe(fixture.source);
    const failed = failures(fixture, early);
    expect(failed).toContain("x=65535");
    expect(failed).toContain("x=32768");
  });

  it("copy_array that copies one word too few is caught, including the length-1 case", () => {
    const fixture = byName("copy_array");
    const fewer = fixture.source.replace("@left\nM=D\n@11", "@left\nM=D-1\n@11");
    expect(fewer).not.toBe(fixture.source);
    const failed = failures(fixture, fewer);
    expect(failed.some((label) => label.startsWith("n=1 "))).toBe(true);
    expect(failed.length).toBeGreaterThan(10);
  });

  it("a program that is right on the screen but never halts times out on a halting test", () => {
    const fixture = byName("clear_screen");
    const spins = fixture.source.replace("(END)\n@END\n0;JMP", "(END)\n@SPIN\nD;JGE\n(SPIN)\n@SPIN\nM=M+1\n@END\n0;JMP");
    const first = fixture.family(3)[0];
    const result = runAssembly(spins, first.test);
    expect(result.passed).toBe(false);
    expect(result.timedOut).toBe(true);
  });
});

// ---- Automatic mutation testing ---------------------------------------------------------------------
//
// Every line of a program is edited a little (deleted, a computation moved to its neighbour in the table,
// a destination or a jump swapped, a number moved by one) and the family must notice. A mutant is KILLED when
//   * some case fails: wrong memory, a time-out, a fault; or
//   * the program is meant to halt and no longer ends in its end-of-program loop (the harness lets it run
//     off its last instruction and reports `halted: false`). The contract of a halting fixture is "the right
//     answer AND the end loop is reached": the same contract the "passes its whole family" tests above
//     assert for the real programs.
// Scratch RAM (13..31, where variables live) starts as garbage in every case, so a mutant that stops
// initialising a variable is killed too.
//
// Mutants that no test can tell from the original do not count against the family. Three rules, each
// provable from the instruction set, find them:
//   self-assignment            a line without a destination gains `X=` for the register X it already
//                              computes (`D;JLE` -> `D=D;JLE`): storing a register's own value changes nothing;
//   jump-ignores-computation   `JMP` jumps whatever the computation is, so `0;JMP` -> `1;JMP` is the same program;
//   dead-d-before-jump         `0;JMP` -> `D=0;JMP` only changes D, and D is overwritten (or never read)
//                              on every path from the jump target on (see dIsDeadAfterJump).
// A rule only CLAIMS equivalence. Every claim is verified by running the original and the mutant on every
// case and comparing the whole memory, the cycle count and the stop reason: a claim that fails its
// verification fails the test, because the rule would be unsound.
//
// The mutants that survive are real, and each one is listed in RESIDUAL below with the reason a test of the
// program's specification cannot see it. A survivor without a reason fails the test, so a family that gets
// weaker, or a program that grows a new blind spot, is noticed.

/** The 28 computations, in a fixed order (the mutator moves each computation to its neighbours). */
const COMP_ORDER = [
  "0", "1", "-1", "D", "A", "!D", "!A", "-D", "-A", "D+1", "A+1", "D-1", "A-1", "D+A", "D-A", "A-D", "D&A", "D|A",
  "M", "!M", "-M", "M+1", "M-1", "D+M", "D-M", "M-D", "D&M", "D|M",
];
const JUMP_SWAP: Record<string, string> = { JGT: "JGE", JGE: "JGT", JLT: "JLE", JLE: "JLT", JEQ: "JNE", JNE: "JEQ", JMP: "" };
const DEST_SWAP: Record<string, string> = { "": "D", M: "D", D: "M", MD: "M", A: "M", AM: "M", AD: "D", AMD: "M" };

type EquivalenceRule = "self-assignment" | "jump-ignores-computation" | "dead-d-before-jump";

interface Mutant {
  description: string;
  source: string;
  /** 1-based number of the edited line. */
  line: number;
  /** A rule that claims no test can tell this mutant from the original (believed only after it is verified). */
  claim?: EquivalenceRule;
}

function mutantsOf(source: string): Mutant[] {
  const lines = source.split("\n");
  const mutants: Mutant[] = [];
  const add = (index: number, replacement: string | undefined, description: string, claim?: EquivalenceRule): void => {
    const copy = lines.slice();
    if (replacement === undefined) copy.splice(index, 1);
    else copy[index] = replacement;
    const text = copy.join("\n");
    if (text !== source) mutants.push({ description: `line ${index + 1}: ${description}`, source: text, line: index + 1, claim });
  };
  lines.forEach((line, index) => {
    const t = line.trim();
    if (t === "" || t.startsWith("//") || t.startsWith("(")) return;
    add(index, undefined, `delete \`${t}\``);
    const number = /^@(\d+)$/.exec(t);
    if (number !== null) {
      const n = Number(number[1]);
      add(index, `@${n + 1}`, `${t} -> @${n + 1}`);
      if (n > 0) add(index, `@${n - 1}`, `${t} -> @${n - 1}`);
      return;
    }
    if (t.startsWith("@")) return;
    const parts = /^(?:([ADM]+)=)?([^;]+)(?:;(\w+))?$/.exec(t);
    if (parts === null) return;
    const dest = parts[1] ?? "";
    const comp = parts[2];
    const jump = parts[3] ?? "";
    const at = COMP_ORDER.indexOf(comp);
    const build = (d: string, c: string, j: string): string => `${d === "" ? "" : `${d}=`}${c}${j === "" ? "" : `;${j}`}`;
    const unconditionalWithoutDest = dest === "" && jump === "JMP";
    if (at >= 0) {
      for (const offset of [1, -1]) {
        const other = COMP_ORDER[(at + offset + COMP_ORDER.length) % COMP_ORDER.length];
        add(index, build(dest, other, jump), `${t} -> ${build(dest, other, jump)}`, unconditionalWithoutDest ? "jump-ignores-computation" : undefined);
      }
    }
    const newDest = DEST_SWAP[dest];
    const claim: EquivalenceRule | undefined = dest === "" && newDest === comp
      ? "self-assignment"
      : unconditionalWithoutDest && newDest === "D" ? "dead-d-before-jump" : undefined;
    add(index, build(newDest, comp, jump), `${t} -> ${build(newDest, comp, jump)}`, claim);
    if (jump !== "") add(index, build(dest, comp, JUMP_SWAP[jump]), `${t} -> ${build(dest, comp, JUMP_SWAP[jump])}`);
  });
  return mutants;
}

/** What a run leaves behind: the whole memory (not just the cells a test checks), the cycles, and why it stopped. */
function finalState(source: string, test: ProgramTest): { cycles: number; reason: string; memory: Uint16Array } {
  const words = assemble(source).words;
  const computer = new HackComputer(words);
  for (const [key, value] of Object.entries(test.setup.ram ?? {})) {
    const address = Number(key);
    if (address === KEYBOARD_ADDRESS) computer.pressKey(value & 0xffff);
    else computer.memory.write(address, value);
  }
  if (test.setup.keyboard !== undefined) computer.pressKey(test.setup.keyboard);
  const outcome = computer.run(test.run.maxCycles, undefined, {
    stopWhenHalted: test.run.stopWhenHalted ?? true, stopAtPc: test.run.stopAtPc, endOfProgram: words.length,
  });
  return { cycles: outcome.cycles, reason: outcome.reason, memory: computer.memory.words.slice() };
}

/** Index of the first word where the two memories differ, or -1. */
function firstDifference(a: Uint16Array, b: Uint16Array): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return i;
  return a.length === b.length ? -1 : Math.min(a.length, b.length);
}

/**
 * True when register D is certainly not read after the unconditional jump at `jumpAddress` before it is
 * overwritten. The jump target is the `@value` just before the jump. From the target the walk follows the
 * program the way the machine would: an A-instruction sets A; a C-instruction whose ALU input x is D (the
 * zx bit is 0) reads D, so the answer is "not dead"; one that writes D (destination bit 4) makes D dead;
 * `;JMP` follows A when it is known from the walk; a conditional jump is not analysed ("not dead").
 * A path that loops without ever reading D (the idle loop `(END) @END 0;JMP`, say) or that runs off the
 * end of the program is dead too. The one exception: if the walk comes back to the mutated jump itself
 * the answer is "not dead", because `D=0;JMP` is then executed over and over, and a loop that stores
 * something is no longer recognised as halted (the run would never report a halt).
 */
function dIsDeadAfterJump(words: readonly number[], jumpAddress: number): boolean {
  const before = words[jumpAddress - 1];
  if (before === undefined || (before & 0x8000) !== 0) return false;
  let pc = before;
  let a: number | undefined = before;
  const seen = new Set<number>();
  for (let steps = 0; steps < 1000; steps++) {
    if (pc === jumpAddress) return false;
    if (pc >= words.length || seen.has(pc)) return true;
    seen.add(pc);
    const word = words[pc];
    if ((word & 0x8000) === 0) {
      a = word;
      pc++;
      continue;
    }
    if (((word >> 11) & 1) === 0) return false;
    if ((word & 0x10) !== 0) return true;
    if ((word & 0x20) !== 0) a = undefined;
    const jump = word & 7;
    if (jump === 0) pc++;
    else if (jump === 7 && a !== undefined) pc = a;
    else return false;
  }
  return false;
}

/** The labels of the cases a replaced program fails; the replacement must really change the source and still assemble. */
function failingLabels(fixture: TestProgram, from: string, to: string): string[] {
  const source = fixture.source.replace(from, to);
  expect(source, `${fixture.name}: the text to replace is not in the program`).not.toBe(fixture.source);
  expect(assemble(source).ok, `${fixture.name}: the edited program must assemble`).toBe(true);
  return fixture.family(5).filter((c) => !runAssembly(source, c.test).passed).map((c) => c.label);
}

/** The address of the nth instruction with exactly this text. */
function addressOf(program: TestProgram, text: string, nth = 0): number {
  return assemble(program.source).listing.filter((e) => e.text === text)[nth].address;
}

describe("program families: scratch RAM and the way a program ends are part of the contract", () => {
  it("scratch cells start as garbage in every case and nothing is expected of them, except a sentinel the case sets itself", () => {
    let garbage = 0;
    let sentinels = 0;
    for (const fixture of ALL_FAMILIES) {
      for (const c of fixture.family(1)) {
        for (let address = SCRATCH_FIRST; address <= SCRATCH_LAST; address++) {
          const start = c.test.setup.ram?.[address];
          const end = c.test.expect.ram?.[address];
          if (start === 0xbeef && end === undefined) garbage++;
          else if (start !== undefined && start === end) sentinels++; // clear_screen guards RAM[15] and RAM[17] around its variable
          else throw new Error(`${fixture.name} ${c.label}: RAM[${address}] starts as ${String(start)} and is expected to end as ${String(end)}`);
        }
      }
    }
    expect(garbage).toBeGreaterThan(1000);
    expect(sentinels).toBeGreaterThan(0);
    expect([SCRATCH_FIRST, SCRATCH_LAST]).toEqual([13, 31]);
  });

  it("a made-up program that counts on a zeroed variable is caught: running_totals without `total = 0`", () => {
    const failed = failingLabels(madeUp("running_totals"), "@total\nM=0\n", "");
    expect(failed.length).toBeGreaterThan(14);
    expect(failed.some((label) => /^n=(0|-3) /.test(label))).toBe(false); // nothing to add up, so nothing to get wrong
  });

  it("a halting program that skips its end loop still has the right memory, but is reported as not halted", () => {
    const program = madeUp("common_divisor");
    const noLoop = program.source.replace("(END)\n@END\n0;JMP", "(END)\n@END");
    expect(noLoop).not.toBe(program.source);
    expect(runAssembly(noLoop, program.family(1)[0].test)).toMatchObject({ passed: true, halted: false, ranOffEnd: true, stopReason: "endOfProgram" });
  });

  it("the forever program that loses its last jump runs off its end instead of running for the whole budget", () => {
    const program = madeUp("key_tally");
    const oneShot = program.source.replace("(IDLE)\n@11\nM=M+1\n@LOOP\n0;JMP", "(IDLE)\n@11\nM=M+1\n@LOOP");
    expect(oneShot).not.toBe(program.source);
    const idle = program.family(1).find((c) => c.label === "key 0, 805 cycles from 0");
    if (idle === undefined) throw new Error("no such case");
    expect(runAssembly(program.source, idle.test)).toMatchObject({ passed: true, halted: false, ranOffEnd: false });
    expect(runAssembly(oneShot, idle.test)).toMatchObject({ passed: false, ranOffEnd: true, stopReason: "endOfProgram" });
  });

  it("dIsDeadAfterJump (the rule behind `0;JMP -> D=0;JMP`): proofs and refusals", () => {
    const divisor = madeUp("common_divisor");
    const words = assemble(divisor.source).words;
    // the jumps back to LOOP, which starts with `@x D=M` (D overwritten before any read)
    expect(dIsDeadAfterJump(words, addressOf(divisor, "0;JMP", 0))).toBe(true);
    expect(dIsDeadAfterJump(words, addressOf(divisor, "0;JMP", 1))).toBe(true);
    // the idle loop's own jump comes round again (it would then run `D=0;JMP` forever), so it is never "dead"
    expect(dIsDeadAfterJump(words, addressOf(divisor, "0;JMP", 2))).toBe(false);
    // a jump to an instruction that stores D at once
    expect(dIsDeadAfterJump(assemble("@STORE\n0;JMP\n(STORE)\n@9\nM=D").words, 1)).toBe(false);
    // a jump that does not directly follow an `@value` cannot be analysed (address 0 has no predecessor,
    // and the word before address 2 is the C-instruction D=M)
    expect(dIsDeadAfterJump(words, 0)).toBe(false);
    expect(dIsDeadAfterJump(words, 2)).toBe(false);
  });
});

describeWithSolutions("asm fixtures: scratch RAM and the way a program ends are part of the contract", () => {
  it("a program that counts on zeroed variables is caught: fibonacci without `a = 0`, sum_to_n without loading its counter", () => {
    expect(failingLabels(byName("fibonacci"), "@a\nM=0\n", "").length).toBeGreaterThan(20);
    // `remaining` is set from RAM[10]; leave it out and the loop starts from garbage (a negative count: it never runs)
    const sumFailed = failingLabels(byName("sum_to_n"), "@10\nD=M\n@remaining\nM=D\n", "");
    expect(sumFailed.length).toBeGreaterThan(10);
    expect(sumFailed).toContain("n=10");
    expect(sumFailed).not.toContain("n=-1"); // a count of 0 or less gives the right answer, 0, even from garbage
  });

  it("fill_while_key that forgets to pick white when no key is held is caught by the cases with no key", () => {
    const failed = failingLabels(byName("fill_while_key"), "@colour\nM=0\n@PAINT", "@PAINT");
    expect(failed).toContain("no key, blank screen -> stays blank");
    expect(failed).toContain("no key, black screen -> cleared");
    expect(failed).not.toContain("key held, blank screen -> all black");
  });

  it("a halting program that skips its end loop still has the right memory, but is reported as not halted", () => {
    const fixture = byName("add_cells");
    const noLoop = fixture.source.replace("(END)\n@END\n0;JMP", "(END)\n@END");
    expect(noLoop).not.toBe(fixture.source);
    const result = runAssembly(noLoop, fixture.family(1)[0].test);
    expect(result.passed).toBe(true);
    expect(result.halted).toBe(false);
    expect(result.ranOffEnd).toBe(true);
    expect(result.stopReason).toBe("endOfProgram");
  });

  it("the forever program that loses its loop-back jump runs off its end instead of running for the whole budget", () => {
    const fixture = byName("fill_while_key");
    const oneShot = fixture.source.replace("@RESTART\n0;JMP", "@RESTART");
    expect(oneShot).not.toBe(fixture.source);
    const first = fixture.family(1)[0];
    expect(runAssembly(fixture.source, first.test)).toMatchObject({ passed: true, halted: false, ranOffEnd: false });
    // the screen ends up right after one pass, so the memory check passes, but the program no longer runs forever
    expect(runAssembly(oneShot, first.test)).toMatchObject({ passed: true, ranOffEnd: true, stopReason: "endOfProgram" });
  });

  it("dIsDeadAfterJump (the rule behind `0;JMP -> D=0;JMP`): proofs and refusals on real programs", () => {
    const words = (name: string): number[] => assemble(byName(name).source).words;
    // sign_of: the jump to the idle loop; D is never read there
    expect(dIsDeadAfterJump(words("sign_of"), addressOf(byName("sign_of"), "0;JMP", 0))).toBe(true);
    // max_of_two: the jump to COMPARE, which starts with `@10 D=M` (D overwritten before any read)
    expect(dIsDeadAfterJump(words("max_of_two"), addressOf(byName("max_of_two"), "0;JMP", 0))).toBe(true);
    // max_of_two: the jump to STORE, which stores D at once
    expect(dIsDeadAfterJump(words("max_of_two"), addressOf(byName("max_of_two"), "0;JMP", 1))).toBe(false);
    // the idle loop's own jump comes round again (it would then run `D=0;JMP` forever), so it is never "dead"
    expect(dIsDeadAfterJump(words("add_cells"), addressOf(byName("add_cells"), "0;JMP", 0))).toBe(false);
    // a jump that does not directly follow an `@value` cannot be analysed (address 0 has no predecessor,
    // and the word before address 2 is the C-instruction D=M)
    expect(dIsDeadAfterJump(words("add_cells"), 0)).toBe(false);
    expect(dIsDeadAfterJump(words("add_cells"), 2)).toBe(false);
  });
});

interface Residual {
  /** Matches the description of a surviving mutant, such as "line 13: D;JLE -> D;JLT". */
  match: RegExp;
  reason: string;
}

// Reasons that come up again and again.
const TIE = "a tie: at the boundary value both branches end up storing the same number, so no test of the specification can tell them apart";
const A_STILL_END = "A still holds END from the jump that led here (nothing changes A in between), so the final `0;JMP` still jumps to itself";
const EXTRA_PASS = "the loop runs one extra, harmless pass: after bit 15 the doubled mask wraps to 0, the stale D (the old mask 0x8000) is non-zero, and the pass with mask 0 counts nothing";

/** The survivors that remain after the three equivalence rules, per program, each with its reason. */
const RESIDUAL: Record<string, Residual[]> = {
  common_divisor: [
    { match: /^line 18: D;JLT -> D;JLE$/, reason: "the same program: a difference of 0 has already left through `D;JEQ` two lines above, so D is never 0 here" },
  ],
  running_totals: [
    { match: /^line 31: delete `@END`$/, reason: A_STILL_END },
  ],
  screen_stripe: [
    { match: /^line 4: D=D\+A -> D=D-A$/, reason: "the same address: column - 16384 and column + 16384 differ by 32768, and an address has only 15 bits" },
  ],
  max_of_two: [
    { match: /^line 12: D;JLT -> D;JLE$/, reason: `${TIE}: for b = 0 (and a >= 0) both branches store a, the larger of a and 0` },
    { match: /^line 20: D;JGE -> D;JGT$/, reason: `${TIE}: for b = 0 (and a < 0) the other branch compares a - 0, which is negative, and still stores b` },
    { match: /^line 28: D;JGT -> D;JGE$/, reason: `${TIE}: when a = b both branches store that number` },
  ],
  sum_to_n: [
    { match: /^line 12: delete `@END`$/, reason: "equivalent by coincidence: the stale A is 16, the address of the variable `remaining`, which is also the ROM address of the final self-jump, so the exit still lands in the idle loop" },
    { match: /^line 13: D;JLE -> D;JLT$/, reason: "only the private counter differs (it ends at -1 instead of 0): the extra pass adds 0, so RAM[11] is the same" },
    { match: /^line 21: delete `@END`$/, reason: A_STILL_END },
  ],
  multiply_by_adding: [
    { match: /^line 13: delete `@END`$/, reason: "equivalent by coincidence: the stale A is 16, the address of the variable `times`, which is also the ROM address of the final self-jump, so the exit still lands in the idle loop" },
    { match: /^line 24: delete `@END`$/, reason: A_STILL_END },
  ],
  absolute_value: [
    { match: /^line 7: D;JLT -> D;JLE$/, reason: `${TIE}: for x = 0 the negative branch computes -0, which is 0` },
  ],
  countdown_fill: [
    { match: /^line 27: delete `@END`$/, reason: A_STILL_END },
  ],
  copy_array: [
    { match: /^line 36: delete `@END`$/, reason: A_STILL_END },
  ],
  count_set_bits: [
    { match: /^line 15: delete `@11`$/, reason: "equivalent by coincidence: without `@11` the increment uses A = NEXT, and NEXT is ROM address 11, the same number as the result cell RAM[11]" },
    { match: /^line 21: delete `D=M`$/, reason: EXTRA_PASS },
    { match: /^line 21: D=M -> M=M$/, reason: EXTRA_PASS },
  ],
  min_of_array: [
    { match: /^line 33: D;JLT -> D;JLE$/, reason: `${TIE}: for a best of 0 and x >= 0 the other branch compares x - 0 >= 0 and also keeps the best` },
    { match: /^line 41: D;JGE -> D;JGT$/, reason: `${TIE}: for a best of 0 and x < 0 the other branch compares x - 0 < 0 and also takes x` },
    { match: /^line 50: D;JGE -> D;JGT$/, reason: `${TIE}: when x equals the best, taking x or keeping the best leaves the same number` },
    { match: /^line 65: delete `@END`$/, reason: A_STILL_END },
  ],
  sign_of: [
    { match: /^line 11: delete `@END`$/, reason: "equivalent by coincidence: the stale A is 11, the ROM address of the `@END` that starts the idle loop of the negative branch, so the jump still ends in an idle loop" },
  ],
  fibonacci: [
    { match: /^line 20: D=D\+M -> M=D\+M$/, reason: "an equally valid recurrence: the pair becomes (a + b, a) instead of (b, a + b), and its first member is still F(k) after k passes; only the private variable b differs" },
  ],
};

const reasonFor = (program: string, description: string): string | undefined =>
  (RESIDUAL[program] ?? []).find((r) => r.match.test(description))?.reason;

/** One test for each program: the family notices every small edit, apart from the documented ones. */
function testsOfMutations(programs: readonly TestProgram[]): void {
  const summary: string[] = [];
  const residualByProgram: Record<string, string[]> = {};

  for (const fixture of programs) {
    it(`${fixture.name}: every mutant is killed, provably equivalent, or a documented survivor`, () => {
      const screen = fixture.name === "fill_while_key" || fixture.name === "clear_screen";
      const cases = fixture.family(99, 8).slice(0, screen ? 4 : 28);
      const original = assemble(fixture.source);
      const addressOfLine = new Map(original.listing.map((entry) => [entry.line, entry.address]));
      const originalStates = cases.map((c) => finalState(fixture.source, c.test));
      let valid = 0;
      let killed = 0;
      let equivalent = 0;
      const survivors: string[] = [];
      for (const mutant of mutantsOf(fixture.source)) {
        if (!assemble(mutant.source).ok) continue;
        valid++;

        // A rule's claim of equivalence is believed only after it is proved for this program and verified by running.
        let claim = mutant.claim;
        if (claim === "dead-d-before-jump") {
          const address = addressOfLine.get(mutant.line);
          if (address === undefined || !dIsDeadAfterJump(original.words, address)) claim = undefined;
        }
        if (claim !== undefined) {
          cases.forEach((c, i) => {
            const state = finalState(mutant.source, c.test);
            const label = `${fixture.name} ${mutant.description} (${claim}) on ${c.label}`;
            expect(state.reason, label).toBe(originalStates[i].reason);
            expect(state.cycles, label).toBe(originalStates[i].cycles);
            expect(firstDifference(state.memory, originalStates[i].memory), `${label}: first differing memory word`).toBe(-1);
          });
          equivalent++;
          continue;
        }

        const dies = cases.some((c) => {
          const result = runAssembly(mutant.source, c.test);
          // how the program ends is part of its contract: a halting fixture reaches its end loop,
          // the forever fixture neither halts nor runs off its last instruction
          return !result.passed || (fixture.halts ? !result.halted : result.halted || result.ranOffEnd);
        });
        if (dies) killed++;
        else survivors.push(mutant.description);
      }
      const counted = valid - equivalent;
      residualByProgram[fixture.name] = survivors;
      summary.push(`${fixture.name.padEnd(20)} ${String(killed).padStart(3)}/${String(counted).padEnd(3)} killed (${((100 * killed) / counted).toFixed(0)}%), ${equivalent} provably equivalent, ${survivors.length} documented survivors`);

      expect(valid, `${fixture.name} has mutants`).toBeGreaterThan(20);
      const unexplained = survivors.filter((description) => reasonFor(fixture.name, description) === undefined);
      expect(unexplained, `${fixture.name}: survivors with no documented reason (add a test case that kills them, or explain them in RESIDUAL)`).toEqual([]);
      // Every survivor is documented, so this is a floor, not the evidence. The rates observed are 94% to 100%
      // of the mutants that are not provably equivalent; 90% leaves room for one more tie mutant in a short program.
      expect(killed / counted, `${fixture.name}: survivors ${JSON.stringify(survivors)}`).toBeGreaterThanOrEqual(0.9);
    });
  }

  it("prints the kill rates and the surviving mutants (visible with --silent=false)", () => {
    console.info(`mutation kill rates:\n${summary.join("\n")}`);
    for (const [name, survivors] of Object.entries(residualByProgram)) {
      if (survivors.length > 0) console.info(`survivors of ${name}:\n  ${survivors.join("\n  ")}`);
    }
    expect(summary).toHaveLength(programs.length);
  });

  it("every documented survivor still survives, so the table of reasons never goes stale", () => {
    for (const [name, survivors] of Object.entries(residualByProgram)) {
      for (const entry of RESIDUAL[name] ?? []) {
        expect(survivors.some((description) => entry.match.test(description)), `${name}: ${entry.match} no longer survives, remove it from RESIDUAL`).toBe(true);
      }
    }
  });
}

describe("made-up programs: mutation testing (edit the program a little; the family must notice)", () => testsOfMutations(TEST_PROGRAMS));
describeWithSolutions("asm fixtures: mutation testing (edit the program a little; the family must notice)", () => testsOfMutations(ASM_SOLUTIONS));
