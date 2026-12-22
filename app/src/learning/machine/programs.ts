// Program-test harness (docs/NAND_COURSE_ARCHITECTURE.md section 4): runs an assembly program (or
// machine code) on a fresh HackComputer with a prepared memory, then compares memory with what the
// test expects and explains any difference in plain English.
//
// How a run ends (see ProgramTest.run):
//   * By default the run stops as soon as the program reaches its end-of-program loop
//     `(END) @END 0;JMP` (stopWhenHalted, default true) and the memory is compared there.
//   * `stopAtPc` stops after the step that lands on that address, before it executes.
//   * A program that never halts (for example one that polls the keyboard forever) is tested with
//     `stopWhenHalted: false` and no `stopAtPc`: that is a FIXED-LENGTH run of exactly `maxCycles`
//     cycles, and using them all is not a time-out.
//   * In every other case, using up `maxCycles` without a stop condition is a time-out and a failure.
//   * A program that runs past its last instruction is stopped there (the empty ROM only executes
//     `@0`) and the memory is compared; `ranOffEnd` says so, and the summary mentions it.
//   * The first memory fault (reading or writing an unmapped address, writing the keyboard, executing
//     a word that is not a valid instruction) stops the run and fails the test.

import type { Diagnostic } from "../hdl/types";
import { assemble } from "./assembler";
import { HackComputer, type MachineFault, type StopReason, type TraceEntry } from "./cpu";
import { toSigned } from "./alu";
import { KEYBOARD_ADDRESS, SCREEN_BASE, memoryRegion } from "./memory";
import { ROM_WORDS } from "./isa";

/** A test may ask for at most this many cycles (a guard against a typo freezing the UI). */
export const MAX_PROGRAM_TEST_CYCLES = 50_000_000;
const TRACE_LINES = 32;

export interface ProgramTest {
  setup: {
    /** Words to place in RAM, screen or keyboard before the run (address -> value, -32768..65535). */
    ram?: Record<number, number>;
    /** Key code held down for the whole run (same as setting RAM[24576]). */
    keyboard?: number;
  };
  run: {
    maxCycles: number;
    /** Stop after the step that lands on this address (before that instruction executes). */
    stopAtPc?: number;
    /** Stop when the end-of-program loop is reached. Default true. */
    stopWhenHalted?: boolean;
  };
  expect: {
    /** Words that must be in memory when the run ends (address -> value). */
    ram?: Record<number, number>;
    /** true: at least one pixel is black; false: the screen is blank. */
    screenNonZero?: boolean;
  };
}

export interface RamMismatch {
  address: number;
  /** Unsigned 16-bit value the test expected. */
  expected: number;
  /** Unsigned 16-bit value found. */
  actual: number;
}

export type ProgramStopReason = StopReason | "assemblyFailed" | "loadFailed";

export interface ProgramRunResult {
  passed: boolean;
  /** Cycles executed. */
  cycles: number;
  mismatches: RamMismatch[];
  /** The run used all of `maxCycles` without reaching a stop condition (never true for a fixed-length run). */
  timedOut: boolean;
  /** The machine was in the end-of-program loop when the run ended. */
  halted: boolean;
  /** A plain-English account of the outcome and, on failure, of what differs. */
  summary: string;
  /** The last 32 instructions executed (fewer if the run was shorter), oldest first. */
  lastTrace: TraceEntry[];
  // Additions to the documented shape:
  stopReason: ProgramStopReason;
  /** The program counter went past the last instruction of the program. */
  ranOffEnd: boolean;
  faults: MachineFault[];
  /** Assembler diagnostics (errors and warnings) when the program was given as source text. */
  diagnostics: Diagnostic[];
  /** Whether any pixel was black when the run ended. */
  screenNonZero: boolean;
}

/** Thrown when the ProgramTest itself is malformed: that is a mistake in the test, not in the program. */
export class ProgramTestError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`Invalid program test: ${problems.join(" ")}`);
    this.name = "ProgramTestError";
    this.problems = problems;
  }
}

function isWord(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= -32768 && value <= 65535;
}

function checkRam(where: string, ram: unknown, problems: string[]): void {
  if (ram === undefined) return;
  if (typeof ram !== "object" || ram === null) {
    problems.push(`${where} must be an object mapping addresses to words.`);
    return;
  }
  for (const [key, value] of Object.entries(ram)) {
    if (!/^[0-9]+$/.test(key) || memoryRegion(Number(key)) === undefined) {
      problems.push(`${where} has the key "${key}", which is not a mapped address (0..24576).`);
    }
    if (!isWord(value)) problems.push(`${where}[${key}] is ${String(value)}, which is not a 16-bit word (-32768..65535).`);
  }
}

/** Lists everything wrong with a ProgramTest (an empty list means it is usable). */
export function validateProgramTest(test: ProgramTest): string[] {
  const problems: string[] = [];
  if (typeof test !== "object" || test === null) return ["The test must be an object with setup, run and expect."];
  const { setup, run, expect } = test as { setup?: ProgramTest["setup"]; run?: ProgramTest["run"]; expect?: ProgramTest["expect"] };

  if (typeof setup !== "object" || setup === null) {
    problems.push("setup is missing (use {} when nothing needs preparing).");
  } else {
    checkRam("setup.ram", setup.ram, problems);
    if (setup.keyboard !== undefined) {
      if (typeof setup.keyboard !== "number" || !Number.isInteger(setup.keyboard) || setup.keyboard < 0 || setup.keyboard > 0xffff) {
        problems.push(`setup.keyboard is ${String(setup.keyboard)}, which is not a key code (0..65535).`);
      }
      if (setup.ram !== undefined && Object.hasOwn(setup.ram, KEYBOARD_ADDRESS)) {
        problems.push("setup sets the keyboard twice: both setup.keyboard and setup.ram[24576].");
      }
    }
  }

  if (typeof run !== "object" || run === null) {
    problems.push("run is missing (it needs at least maxCycles).");
  } else {
    if (typeof run.maxCycles !== "number" || !Number.isInteger(run.maxCycles) || run.maxCycles < 1 || run.maxCycles > MAX_PROGRAM_TEST_CYCLES) {
      problems.push(`run.maxCycles is ${String(run.maxCycles)}; it must be a whole number from 1 to ${MAX_PROGRAM_TEST_CYCLES}.`);
    }
    if (run.stopAtPc !== undefined && (typeof run.stopAtPc !== "number" || !Number.isInteger(run.stopAtPc) || run.stopAtPc < 0 || run.stopAtPc >= ROM_WORDS)) {
      problems.push(`run.stopAtPc is ${String(run.stopAtPc)}; it must be a ROM address from 0 to ${ROM_WORDS - 1}.`);
    }
    if (run.stopWhenHalted !== undefined && typeof run.stopWhenHalted !== "boolean") {
      problems.push("run.stopWhenHalted must be true or false.");
    }
  }

  if (typeof expect !== "object" || expect === null) {
    problems.push("expect is missing (use {} to check only that the program runs without a fault).");
  } else {
    checkRam("expect.ram", expect.ram, problems);
    if (expect.screenNonZero !== undefined && typeof expect.screenNonZero !== "boolean") {
      problems.push("expect.screenNonZero must be true or false.");
    }
  }
  return problems;
}

/** A word as a learner reads it: signed decimal, with the unsigned hex alongside when bit 15 is set. */
function showWord(value: number): string {
  const unsigned = value & 0xffff;
  return unsigned >= 0x8000 ? `${unsigned - 0x10000} (0x${unsigned.toString(16).toUpperCase()})` : String(unsigned);
}

/** `RAM[2] (R2)`, `RAM[16384] (screen row 0, pixels 0-15)`, `RAM[24576] (KBD, the keyboard)`. */
export function describeAddress(address: number): string {
  if (address === KEYBOARD_ADDRESS) return "RAM[24576] (KBD, the keyboard)";
  if (address >= 0 && address < 16) return `RAM[${address}] (R${address})`;
  if (address >= SCREEN_BASE && address < KEYBOARD_ADDRESS) {
    const offset = address - SCREEN_BASE;
    const row = offset >> 5;
    const first = (offset & 31) * 16;
    return `RAM[${address}] (screen row ${row}, pixels ${first}-${first + 15})`;
  }
  return `RAM[${address}]`;
}

/** One readable line for a trace entry, for example `41: [12] D=D+M  D 3 -> 8`. */
export function formatTraceEntry(entry: TraceEntry): string {
  let line = `${entry.cycle}: [${entry.pc}] ${entry.text}`;
  const changes: string[] = [];
  if (entry.aAfter !== entry.aBefore) changes.push(`A ${toSigned(entry.aBefore)} -> ${toSigned(entry.aAfter)}`);
  if (entry.dAfter !== entry.dBefore) changes.push(`D ${toSigned(entry.dBefore)} -> ${toSigned(entry.dAfter)}`);
  if (entry.write !== undefined) changes.push(`RAM[${entry.write.address}] ${toSigned(entry.write.before)} -> ${toSigned(entry.write.after)}`);
  if (entry.jumped) changes.push(`jump to ${entry.pcAfter}`);
  if (changes.length > 0) line += `  ${changes.join(", ")}`;
  return line;
}

function failure(stopReason: "assemblyFailed" | "loadFailed", summary: string, diagnostics: Diagnostic[]): ProgramRunResult {
  return {
    passed: false, cycles: 0, mismatches: [], timedOut: false, halted: false, summary, lastTrace: [],
    stopReason, ranOffEnd: false, faults: [], diagnostics, screenNonZero: false,
  };
}

/**
 * Assembles (when given text) or loads (when given words), runs the program under `test`, and
 * reports. Throws ProgramTestError for a malformed test. Never throws for a bad program: assembly
 * errors, unloadable words, timeouts, faults and wrong memory all come back as `passed: false` with
 * a summary a learner can act on.
 */
export function runAssembly(source: string | ArrayLike<number>, test: ProgramTest): ProgramRunResult {
  const problems = validateProgramTest(test);
  if (problems.length > 0) throw new ProgramTestError(problems);

  let words: ArrayLike<number>;
  let diagnostics: Diagnostic[] = [];
  if (typeof source === "string") {
    const assembled = assemble(source);
    diagnostics = assembled.diagnostics;
    if (!assembled.ok) {
      const errors = assembled.diagnostics.filter((d) => d.severity === "error");
      const first = errors[0];
      const where = first.line > 0 ? `Line ${first.line}: ` : "";
      const more = errors.length === 2 ? " (1 more problem follows.)" : errors.length > 2 ? ` (${errors.length - 1} more problems follow.)` : "";
      return failure("assemblyFailed", `The program did not assemble, so it was not run. ${where}${first.message}${first.hint === undefined ? "" : ` ${first.hint}`}${more}`, diagnostics);
    }
    words = assembled.words;
  } else {
    words = source;
  }

  const computer = new HackComputer();
  try {
    computer.loadProgram(words);
  } catch (error) {
    return failure("loadFailed", `The machine code could not be loaded, so it was not run. ${error instanceof Error ? error.message : String(error)}`, diagnostics);
  }

  for (const [key, value] of Object.entries(test.setup.ram ?? {})) {
    const address = Number(key);
    if (address === KEYBOARD_ADDRESS) computer.pressKey(value & 0xffff);
    else computer.memory.write(address, value);
  }
  if (test.setup.keyboard !== undefined) computer.pressKey(test.setup.keyboard);

  const stopWhenHalted = test.run.stopWhenHalted ?? true;
  const stopAtPc = test.run.stopAtPc;
  const fixedLength = !stopWhenHalted && stopAtPc === undefined;
  const outcome = computer.run(test.run.maxCycles, undefined, { stopWhenHalted, stopAtPc, endOfProgram: words.length });

  const timedOut = outcome.reason === "maxCycles" && !fixedLength;
  const ranOffEnd = outcome.reason === "endOfProgram";
  const expectedRam = test.expect.ram ?? {};
  const mismatches: RamMismatch[] = [];
  for (const address of Object.keys(expectedRam).map(Number).sort((x, y) => x - y)) {
    const expected = expectedRam[address] & 0xffff;
    const actual = computer.memory.peek(address);
    if (actual !== expected) mismatches.push({ address, expected, actual });
  }
  const screenNonZero = computer.screenNonZero();
  const screenWrong = test.expect.screenNonZero !== undefined && test.expect.screenNonZero !== screenNonZero;
  const faults = computer.faults.slice();
  const passed = !timedOut && faults.length === 0 && mismatches.length === 0 && !screenWrong;

  const parts: string[] = [passed ? `Passed after ${outcome.cycles} cycles.` : `Failed after ${outcome.cycles} cycles.`];
  if (faults.length > 0) parts.push(`The machine stopped: ${faults[0].message} ${faults[0].hint}`);
  if (timedOut) {
    const last = computer.trace(1)[0];
    parts.push(`The program was still running after ${test.run.maxCycles} cycles${last === undefined ? "" : ` (the program counter is at address ${computer.pc}; the last instruction was ${last.text})`}.`
      + " Look for a loop that never ends.");
  }
  if (ranOffEnd) {
    parts.push(words.length === 0
      ? "The program is empty, so there was nothing to run."
      : `The program ran past its last instruction (address ${words.length - 1}) without reaching an end-of-program loop, so the machine kept executing empty memory.`
        + " End a program with (END) @END 0;JMP.");
  }
  for (const m of mismatches.slice(0, 5)) {
    parts.push(`${describeAddress(m.address)} is ${showWord(m.actual)}, but the test expects ${showWord(m.expected)}.`);
  }
  if (mismatches.length > 5) parts.push(`${mismatches.length - 5} more memory words differ.`);
  if (screenWrong) {
    parts.push(test.expect.screenNonZero === true
      ? "The screen is blank, but the test expects some black pixels."
      : "The screen has black pixels, but the test expects it to be blank.");
  }
  if (passed) {
    const checks = Object.keys(expectedRam).length + (test.expect.screenNonZero === undefined ? 0 : 1);
    parts.push(checks === 0 ? "The test checks only that the program runs without a fault." : `All ${checks} ${checks === 1 ? "check" : "checks"} matched.`);
  }

  return {
    passed, cycles: outcome.cycles, mismatches, timedOut, halted: computer.halted,
    summary: parts.join(" "), lastTrace: computer.trace(TRACE_LINES),
    stopReason: outcome.reason, ranOffEnd, faults, diagnostics, screenNonZero,
  };
}
