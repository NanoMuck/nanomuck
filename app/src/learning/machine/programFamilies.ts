// Test families for the machine tests: what fourteen small Hack assembly programs must do, each as a family of
// ProgramTests whose expectations come from an INDEPENDENT plain-JavaScript oracle (ordinary arithmetic on
// the seeded inputs, not the assembler, emulator or any machine helper). The programs themselves answer
// exercises, so they are not here and not in the public source; ../testSolutions.ts looks for them.
// Imported only by *.test.ts files and test support, never by the application.

import { createRng, type Rng } from "./prng";
import type { ProgramTest } from "./programs";

export interface FamilyCase {
  label: string;
  test: ProgramTest;
}

export interface ProgramFamily {
  /** File stem of the .asm program. */
  name: string;
  description: string;
  /** True when the program ends in the end-of-program loop; false for one that runs forever. */
  halts: boolean;
  /** Edge cases followed by `random` seeded random cases (a default count when omitted). */
  family(seed: number, random?: number): FamilyCase[];
}

/** The 16-bit word of a signed or unsigned number. */
export const word = (value: number): number => ((value % 65536) + 65536) % 65536;

/**
 * Output cells start out holding this value, so a program that forgets to write (or to initialise) its
 * result cannot pass by luck just because a fresh RAM is all zeros.
 */
export const GARBAGE = 0xbeef;

/**
 * The cells a program may use as scratch space: R13..R15 and the first sixteen variable cells (16..31,
 * where the assembler puts variables in order of first use). Every test starts them at GARBAGE, so a
 * program that forgets to initialise a variable, or relies on RAM being zero at power-up, fails.
 * Nothing is ever expected in these cells: they are private to the program, only their start is fixed.
 */
export const SCRATCH_FIRST = 13;
export const SCRATCH_LAST = 31;

export type Ram = Record<number, number>;

/** `setup` with every scratch cell that the case does not use itself set to GARBAGE. */
function withScratch(setup: Ram): Ram {
  const ram: Ram = { ...setup };
  for (let address = SCRATCH_FIRST; address <= SCRATCH_LAST; address++) {
    if (!(address in ram)) ram[address] = GARBAGE;
  }
  return ram;
}

/** One ProgramTest: the memory to start from (scratch cells filled in), what must be there at the end, and the budget. */
export function testOf(setup: Ram, expected: Ram, maxCycles: number, extra: { keyboard?: number; screenNonZero?: boolean; stopWhenHalted?: boolean } = {}): ProgramTest {
  return {
    setup: { ram: withScratch(setup), ...(extra.keyboard === undefined ? {} : { keyboard: extra.keyboard }) },
    run: { maxCycles, ...(extra.stopWhenHalted === undefined ? {} : { stopWhenHalted: extra.stopWhenHalted }) },
    expect: { ram: expected, ...(extra.screenNonZero === undefined ? {} : { screenNonZero: extra.screenNonZero }) },
  };
}

// ---- Two inputs in RAM[10], RAM[11] ----------------------------------------------------------------

const addCellsFamily: ProgramFamily = {
  name: "add_cells",
  description: "RAM[12] = RAM[10] + RAM[11] with 16-bit wraparound.",
  halts: true,
  family(seed, random = 30) {
    const rng = createRng(seed);
    const pairs: Array<[number, number]> = [[0, 0], [1, 1], [0x7fff, 1], [0xffff, 1], [0x8000, 0x8000], [0xffff, 0xffff], [0x1234, 0xedcc], [12345, 54321]];
    for (let i = 0; i < random; i++) pairs.push([rng.word(), rng.word()]);
    return pairs.map(([a, b]) => ({
      label: `a=${a} b=${b}`,
      test: testOf({ 10: a, 11: b, 12: GARBAGE }, { 10: a, 11: b, 12: (a + b) % 65536 }, 100),
    }));
  },
};

const maxOfTwoFamily: ProgramFamily = {
  name: "max_of_two",
  description: "RAM[12] = signed maximum of RAM[10] and RAM[11], correct even when the difference overflows.",
  halts: true,
  family(seed, random = 40) {
    const rng = createRng(seed);
    const pairs: Array<[number, number]> = [
      [32767, -32768], [-32768, 32767], [-1, 0], [0, -1], [5, 5], [-5, -5], [-32768, -32768], [32767, 32767], [0, 0],
      [1, -1], [-1, 1], [-32768, 0], [0, -32768], [100, -100], [-100, 100], [-100, -200], [-200, -100], [200, 100], [100, 200],
    ];
    for (let i = 0; i < random; i++) pairs.push([rng.signed16(), rng.signed16()]);
    return pairs.map(([a, b]) => ({
      label: `a=${a} b=${b}`,
      test: testOf({ 10: a, 11: b, 12: GARBAGE }, { 10: word(a), 11: word(b), 12: word(Math.max(a, b)) }, 200),
    }));
  },
};

const swapFamily: ProgramFamily = {
  name: "swap_cells",
  description: "Exchanges RAM[10] and RAM[11].",
  halts: true,
  family(seed, random = 25) {
    const rng = createRng(seed);
    const pairs: Array<[number, number]> = [[0, 0], [1, 2], [0xffff, 0], [0, 0xffff], [0x8000, 0x7fff]];
    for (let i = 0; i < random; i++) pairs.push([rng.word(), rng.word()]);
    return pairs.map(([a, b]) => ({
      label: `a=${a} b=${b}`,
      test: testOf({ 10: a, 11: b }, { 10: b, 11: a }, 100),
    }));
  },
};

const multiplyFamily: ProgramFamily = {
  name: "multiply_by_adding",
  description: "RAM[12] = RAM[10] * RAM[11] by repeated addition; a count of 0 or less gives 0.",
  halts: true,
  family(seed, random = 25) {
    const rng = createRng(seed);
    const pairs: Array<[number, number]> = [];
    for (const n of [0, 1, 2, 5, 100, 200, -1, -50]) for (const m of [0, 1, 3, 0x7fff, 0x8000, 0xffff]) pairs.push([n, m]);
    for (let i = 0; i < random; i++) pairs.push([rng.int(-5, 200), rng.word()]);
    return pairs.map(([n, m]) => ({
      label: `n=${n} m=${m}`,
      test: testOf({ 10: n, 11: m, 12: GARBAGE }, { 10: word(n), 11: m, 12: ((n > 0 ? n : 0) * m) % 65536 }, 6000),
    }));
  },
};

// ---- One input in RAM[10] --------------------------------------------------------------------------

const sumFamily: ProgramFamily = {
  name: "sum_to_n",
  description: "RAM[11] = 1 + 2 + ... + RAM[10]; 0 when RAM[10] <= 0.",
  halts: true,
  family(seed, random = 20) {
    const rng = createRng(seed);
    const values = [0, 1, 2, 3, 10, 100, 255, -1, -100, -32768];
    for (let i = 0; i < random; i++) values.push(rng.int(-20, 255));
    return values.map((n) => ({
      label: `n=${n}`,
      test: testOf({ 10: n, 11: GARBAGE }, { 10: word(n), 11: n > 0 ? (n * (n + 1)) / 2 : 0 }, 6000),
    }));
  },
};

const absFamily: ProgramFamily = {
  name: "absolute_value",
  description: "RAM[11] = |RAM[10]|; -32768 stays -32768.",
  halts: true,
  family(seed, random = 30) {
    const rng = createRng(seed);
    const values = [0, 1, -1, 32767, -32767, -32768, 100, -100];
    for (let i = 0; i < random; i++) values.push(rng.signed16());
    return values.map((x) => ({
      label: `x=${x}`,
      test: testOf({ 10: x, 11: GARBAGE }, { 10: word(x), 11: word(Math.abs(x)) }, 100),
    }));
  },
};

const signFamily: ProgramFamily = {
  name: "sign_of",
  description: "RAM[11] = -1, 0 or 1 by the sign of RAM[10].",
  halts: true,
  family(seed, random = 20) {
    const rng = createRng(seed);
    const values = [0, 1, -1, 32767, -32768, 100, -100];
    for (let i = 0; i < random; i++) values.push(rng.signed16());
    return values.map((x) => ({
      label: `x=${x}`,
      test: testOf({ 10: x, 11: GARBAGE }, { 10: word(x), 11: word(x > 0 ? 1 : x < 0 ? -1 : 0) }, 100),
    }));
  },
};

const popcountFamily: ProgramFamily = {
  name: "count_set_bits",
  description: "RAM[11] = number of 1 bits in RAM[10].",
  halts: true,
  family(seed, random = 30) {
    const rng = createRng(seed);
    const values = [0, 1, 0xffff, 0x8000, 0x5555, 0xaaaa, 0x7fff, 0xff00, 0x00ff, 0x1234];
    for (let i = 0; i < random; i++) values.push(rng.word());
    return values.map((x) => {
      let ones = 0;
      for (let bit = 0; bit < 16; bit++) ones += Math.floor(x / 2 ** bit) % 2;
      return { label: `x=${x}`, test: testOf({ 10: x, 11: GARBAGE }, { 10: x, 11: ones }, 2000) };
    });
  },
};

const fibonacciFamily: ProgramFamily = {
  name: "fibonacci",
  description: "RAM[11] = F(RAM[10]) with F(0)=0, F(1)=1; 0 for a negative input.",
  halts: true,
  family(seed, random = 6) {
    const rng = createRng(seed);
    const values = Array.from({ length: 24 }, (_, n) => n);
    values.push(-3);
    for (let i = 0; i < random; i++) values.push(rng.int(0, 23));
    const sqrt5 = Math.sqrt(5);
    const phi = (1 + sqrt5) / 2;
    const psi = (1 - sqrt5) / 2;
    return values.map((n) => ({
      label: `n=${n}`,
      // Binet's closed form, rounded: a different method from the program's repeated addition
      test: testOf({ 10: n, 11: GARBAGE }, { 10: word(n), 11: n <= 0 ? 0 : Math.round((phi ** n - psi ** n) / sqrt5) }, 3000),
    }));
  },
};

const countdownFamily: ProgramFamily = {
  name: "countdown_fill",
  description: "Writes n, n-1, ..., 1 into RAM[100...] for n = RAM[10]; nothing for n <= 0.",
  halts: true,
  family(seed, random = 15) {
    const rng = createRng(seed);
    const values = [0, 1, 2, 3, 10, 40, -1, -7];
    for (let i = 0; i < random; i++) values.push(rng.int(-5, 40));
    return values.map((n) => {
      // RAM[99..145] starts as GARBAGE and only RAM[100 .. 100+n-1] may change
      const setup: Ram = { 10: n };
      const expected: Ram = { 10: word(n) };
      for (let address = 99; address <= 145; address++) {
        setup[address] = GARBAGE;
        expected[address] = GARBAGE;
      }
      for (let i = 0; i < Math.max(n, 0); i++) expected[100 + i] = n - i;
      return { label: `n=${n}`, test: testOf(setup, expected, 3000) };
    });
  },
};

// ---- Arrays through pointers -----------------------------------------------------------------------

const copyFamily: ProgramFamily = {
  name: "copy_array",
  description: "Copies RAM[10] words from the address in RAM[11] to the address in RAM[12].",
  halts: true,
  family(seed, random = 15) {
    const rng = createRng(seed);
    const lengths = [0, 1, 2, 5, 30];
    for (let i = 0; i < random; i++) lengths.push(rng.int(0, 30));
    return lengths.map((n, index) => {
      const source = rng.int(300, 3000);
      const gap = rng.int(10, 100);
      const dest = index % 2 === 0 ? source + n + gap : source - n - gap; // above or below the source
      const data = Array.from({ length: n }, () => rng.word());
      const setup: Ram = { 10: n, 11: source, 12: dest };
      const expected: Ram = { 10: n, 11: source, 12: dest };
      // the destination window (one word either side as well) starts as GARBAGE; only dest .. dest+n-1 may change
      setup[dest - 1] = GARBAGE;
      expected[dest - 1] = GARBAGE;
      setup[dest + n] = GARBAGE;
      expected[dest + n] = GARBAGE;
      data.forEach((value, i) => {
        setup[source + i] = value;
        expected[source + i] = value;
        setup[dest + i] = GARBAGE;
        expected[dest + i] = value;
      });
      return { label: `n=${n} from=${source} to=${dest}`, test: testOf(setup, expected, 4000) };
    });
  },
};

const minFamily: ProgramFamily = {
  name: "min_of_array",
  description: "RAM[12] = signed minimum of the RAM[10] words starting at the address in RAM[11].",
  halts: true,
  family(seed, random = 20) {
    const rng = createRng(seed);
    const arrays: number[][] = [
      [7], [-7], [0], [3, 9], [9, 3], [5, 5, 5], [1, 2, 3, 4, 5], [5, 4, 3, 2, 1], [-1, -2, -3], [32767, -32768], [-32768, 32767],
      [100, -100, 50, -50], [0, -1], [-1, 0], [32767, 32767, 32766], [-32768, -32768, -32767],
      // zero against the most negative number: 0 - (-32768) overflows, so a program that treats 0 like a
      // negative element and compares by subtraction picks the wrong one
      [-32768, 0], [0, -32768], [-32768, 1], [1, -32768], [0, 0, 0], [-32768, 0, -32768],
    ];
    for (let i = 0; i < random; i++) {
      const n = rng.int(1, 20);
      const small = rng.bool();
      arrays.push(Array.from({ length: n }, () => (small ? rng.int(-50, 50) : rng.signed16())));
    }
    return arrays.map((values) => {
      const base = rng.int(100, 2000);
      const setup: Ram = { 10: values.length, 11: base, 12: GARBAGE };
      const expected: Ram = { 10: values.length, 11: base, 12: word(Math.min(...values)) };
      values.forEach((value, i) => {
        setup[base + i] = value;
        expected[base + i] = word(value);
      });
      return { label: `[${values.join(", ")}] at ${base}`, test: testOf(setup, expected, 6000) };
    });
  },
};

// ---- The screen and the keyboard -------------------------------------------------------------------

const SCREEN = 16384;
const SCREEN_WORDS = 8192;
const SCREEN_PASS_BUDGET = 120_000; // one pass over the screen takes about 98,000 cycles at most

function allScreen(value: number): Ram {
  const ram: Ram = {};
  for (let i = 0; i < SCREEN_WORDS; i++) ram[SCREEN + i] = value;
  return ram;
}

function scatter(rng: Rng, count: number): Ram {
  const ram: Ram = {};
  for (let i = 0; i < count; i++) ram[SCREEN + rng.int(0, SCREEN_WORDS - 1)] = rng.int(1, 65535);
  return ram;
}

const fillFamily: ProgramFamily = {
  name: "fill_while_key",
  description: "Repaints the whole screen black while a key is held and white otherwise, forever.",
  halts: false,
  family(seed, random = 3) {
    const rng = createRng(seed);
    const forever = { stopWhenHalted: false };
    const cases: FamilyCase[] = [
      { label: "key held, blank screen -> all black", test: testOf({}, allScreen(0xffff), SCREEN_PASS_BUDGET, { ...forever, keyboard: 65, screenNonZero: true }) },
      { label: "no key, blank screen -> stays blank", test: testOf({}, allScreen(0), SCREEN_PASS_BUDGET, { ...forever, screenNonZero: false }) },
      { label: "no key, black screen -> cleared", test: testOf(allScreen(0xffff), allScreen(0), SCREEN_PASS_BUDGET, { ...forever, screenNonZero: false }) },
      { label: "key held over scattered words -> all black", test: testOf(scatter(rng, 200), allScreen(0xffff), SCREEN_PASS_BUDGET, { ...forever, keyboard: 129, screenNonZero: true }) },
      {
        label: "key held, 300 cycles -> the first words are black, the last are not yet",
        test: testOf({}, { ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [SCREEN + i, 0xffff])), [SCREEN + 5000]: 0, 24575: 0 }, 300, { ...forever, keyboard: 65, screenNonZero: true }),
      },
    ];
    for (let i = 0; i < random; i++) {
      const key = rng.bool() ? 0 : rng.int(1, 152);
      cases.push({
        label: `random: key ${key}, scattered screen`,
        test: testOf(scatter(rng, 300), allScreen(key === 0 ? 0 : 0xffff), SCREEN_PASS_BUDGET, { ...forever, keyboard: key, screenNonZero: key !== 0 }),
      });
    }
    return cases;
  },
};

const clearFamily: ProgramFamily = {
  name: "clear_screen",
  description: "Zeroes all 8192 screen words and halts, leaving RAM and the keyboard word alone.",
  halts: true,
  family(seed, random = 4) {
    const rng = createRng(seed);
    const sentinels: Ram = { 15: 1515, 17: 1717, 100: 4242, 16383: 0xbeef };
    const cases: FamilyCase[] = [
      { label: "blank screen stays blank", test: testOf({}, allScreen(0), SCREEN_PASS_BUDGET, { screenNonZero: false }) },
      { label: "black screen is cleared", test: testOf(allScreen(0xffff), allScreen(0), SCREEN_PASS_BUDGET, { screenNonZero: false }) },
      {
        label: "RAM and the keyboard word are not touched",
        test: testOf({ ...sentinels, ...scatter(rng, 50) }, { ...sentinels, ...allScreen(0), 24576: 65 }, SCREEN_PASS_BUDGET, { keyboard: 65, screenNonZero: false }),
      },
    ];
    for (let i = 0; i < random; i++) {
      cases.push({
        label: `random scattered screen ${i + 1}`,
        test: testOf({ ...sentinels, ...scatter(rng, rng.int(1, 500)) }, { ...sentinels, ...allScreen(0) }, SCREEN_PASS_BUDGET, { screenNonZero: false }),
      });
    }
    return cases;
  },
};

/** All fourteen families, in a stable order. */
export const PROGRAM_FAMILIES: readonly ProgramFamily[] = [
  addCellsFamily, maxOfTwoFamily, sumFamily, multiplyFamily, absFamily, countdownFamily, copyFamily,
  popcountFamily, swapFamily, fillFamily, clearFamily, minFamily, signFamily, fibonacciFamily,
];

/** A family together with a program that is meant to pass it. */
export interface TestProgram extends ProgramFamily {
  source: string;
}
