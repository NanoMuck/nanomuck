// Test support for the machine tests: four small Hack assembly programs made up for this repository, each with a
// family of ProgramTests whose expectations come from plain JavaScript (see programFamilies.ts). None of them is
// an exercise of the course, so they can be in the public source: a test that only needs SOME working program
// uses these. Imported only by *.test.ts files, never by the application.

import { createRng } from "./prng";
import { GARBAGE, testOf, word, type FamilyCase, type Ram, type TestProgram } from "./programFamilies";

const SCREEN = 16384;
const SCREEN_WORDS = 8192;
const WORDS_PER_ROW = 32;

const commonDivisor: TestProgram = {
  name: "common_divisor",
  description: "RAM[12] = the greatest common divisor of RAM[10] and RAM[11], both 1 or more.",
  halts: true,
  source: `// take the smaller number from the larger one until both are the same
@10
D=M
@x
M=D
@11
D=M
@y
M=D
(LOOP)
@x
D=M
@y
D=D-M
@DONE
D;JEQ
@Y_IS_LARGER
D;JLT
@x
M=D
@LOOP
0;JMP
(Y_IS_LARGER)
@y
M=-D
@LOOP
0;JMP
(DONE)
@x
D=M
@12
M=D
(END)
@END
0;JMP
`,
  family(seed, random = 16) {
    const rng = createRng(seed);
    const pairs: Array<[number, number]> = [[1, 1], [7, 7], [12, 18], [18, 12], [1, 400], [400, 1], [13, 21], [270, 192], [30000, 20000], [32767, 32767]];
    for (let i = 0; i < random; i++) pairs.push([rng.int(1, 300), rng.int(1, 300)]);
    return pairs.map(([a, b]) => {
      let [p, q] = [a, b];
      while (q !== 0) [p, q] = [q, p % q]; // division with remainder: a different method from the program's subtraction
      return { label: `a=${a} b=${b}`, test: testOf({ 10: a, 11: b, 12: GARBAGE }, { 10: a, 11: b, 12: p }, 8000) };
    });
  },
};

const runningTotals: TestProgram = {
  name: "running_totals",
  description: "Replaces each of the RAM[10] words from the address in RAM[11] on by the total of it and all words before it.",
  halts: true,
  source: `@10
D=M
@left
M=D
@11
D=M
@at
M=D
@total
M=0
(LOOP)
@left
D=M
@END
D;JLE
@at
A=M
D=M
@total
MD=D+M
@at
A=M
M=D
@at
M=M+1
@left
M=M-1
@LOOP
0;JMP
(END)
@END
0;JMP
`,
  family(seed, random = 12) {
    const rng = createRng(seed);
    const lengths = [0, 1, 2, 5, 30, -3];
    for (let i = 0; i < random; i++) lengths.push(rng.int(1, 30));
    return lengths.map((n) => {
      const base = rng.int(300, 3000);
      const count = Math.max(n, 0);
      // one guard word on either side must stay as it is
      const setup: Ram = { 10: n, 11: base, [base - 1]: GARBAGE, [base + count]: GARBAGE };
      const expected: Ram = { ...setup, 10: word(n) };
      let total = 0;
      for (let i = 0; i < count; i++) {
        const value = rng.word();
        total += value;
        setup[base + i] = value;
        expected[base + i] = total % 65536;
      }
      return { label: `n=${n} at ${base}`, test: testOf(setup, expected, 1000) };
    });
  },
};

const screenStripe: TestProgram = {
  name: "screen_stripe",
  description: "Paints the word column RAM[10] (0..31) of the screen black from top to bottom and leaves the rest alone.",
  halts: true,
  source: `@10
D=M
@SCREEN
D=D+A
@at
M=D
@256
D=A
@rows
M=D
(LOOP)
@at
A=M
M=-1
@32
D=A
@at
M=D+M
@rows
MD=M-1
@LOOP
D;JGT
(END)
@END
0;JMP
`,
  family(seed, random = 8) {
    const rng = createRng(seed);
    const columns = [0, 31, 1, 16];
    for (let i = 0; i < random; i++) columns.push(rng.int(0, WORDS_PER_ROW - 1));
    return columns.map((column, index) => {
      const setup: Ram = { 10: column };
      // every second screen starts with some words already painted
      if (index % 2 === 1) for (let i = 0; i < 200; i++) setup[SCREEN + rng.int(0, SCREEN_WORDS - 1)] = rng.int(1, 65535);
      const expected: Ram = { 10: column };
      for (let i = 0; i < SCREEN_WORDS; i++) expected[SCREEN + i] = i % WORDS_PER_ROW === column ? 0xffff : setup[SCREEN + i] ?? 0;
      return { label: `column ${column}, screen ${index + 1}`, test: testOf(setup, expected, 4000, { screenNonZero: true }) };
    });
  },
};

const keyTally: TestProgram = {
  name: "key_tally",
  description: "Forever: adds 1 to RAM[12] on every pass while a key is held, to RAM[11] while none is.",
  halts: false,
  source: `(LOOP)
@KBD
D=M
@IDLE
D;JEQ
@12
M=M+1
@LOOP
0;JMP
(IDLE)
@11
M=M+1
@LOOP
0;JMP
`,
  family(seed, random = 8) {
    const rng = createRng(seed);
    const cases: FamilyCase[] = [];
    const add = (keyboard: number, cycles: number, start: number): void => {
      // Both passes take 8 instructions and count in the 6th, so a run of 8k + 5 cycles has counted k times and one of 8k + 6 once more.
      const passes = cycles < 6 ? 0 : Math.floor((cycles - 6) / 8) + 1;
      const held = keyboard !== 0;
      cases.push({
        label: `key ${keyboard}, ${cycles} cycles from ${start}`,
        test: testOf({ 11: start, 12: start }, { 11: held ? start : (start + passes) % 65536, 12: held ? (start + passes) % 65536 : start }, cycles,
          { keyboard, stopWhenHalted: false, screenNonZero: false }),
      });
    };
    for (const keyboard of [0, 65]) for (const cycles of [5, 6, 805, 806]) add(keyboard, cycles, cycles === 806 ? 0xfffe : 0);
    for (let i = 0; i < random; i++) add(rng.bool() ? 0 : rng.int(1, 152), rng.int(1, 3000), rng.word());
    return cases;
  },
};

/** The four programs, in a stable order. */
export const TEST_PROGRAMS: readonly TestProgram[] = [commonDivisor, runningTotals, screenStripe, keyTally];
