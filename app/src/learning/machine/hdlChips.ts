// Reference built-in chips for the Hack-compatible machine: ROM32K, Screen, Keyboard, Memory, CPU and
// Computer (docs/NAND_COURSE_ARCHITECTURE.md sections 3 and 4). They are behavioural TypeScript, shipped
// as REFERENCES: they let a project be tested before the earlier ones are finished, and are never
// offered as the answer to the project that asks the learner to build them.
//
// The CPU chip runs the very same `cpuStep` function as the emulator (cpu.ts), and the Memory chip
// uses the same HackMemory model, so the chips and HackComputer cannot disagree.
//
// Clocking follows the architecture document: eval() settles combinational outputs from the current
// inputs and the current (committed) state and never changes state; tick() samples the inputs into a
// pending slot; tock() commits it. Between tick and tock the outputs still show the old state.
//
// Extra instance methods (not part of BuiltinInstance) are listed on each class: loading programs,
// pressing keys, reading the screen. An instance that finds a problem it cannot express through pins
// (an unmapped Memory address, ignored writes) also offers diagnostics()/clearDiagnostics(); see
// ReportsDiagnostics. Inside an HDL design the machine sets `report` on every built-in instance, and
// each NEW problem is passed to it too, so it appears among the runtime notes of the simulation.
// None of this changes what the chip does on its pins.

import { registerBuiltin, type BuiltinChip, type BuiltinInstance, type PinSpec } from "../hdl/types";
import { checkProgramWords, cpuStep, type CpuState } from "./cpu";
import { PC_MASK, ROM_WORDS } from "./isa";
import {
  HackMemory, KEYBOARD_ADDRESS, MAP_DESCRIPTION, SCREEN_WORDS, memoryRegion, unpackScreen,
} from "./memory";

export interface ChipDiagnostic {
  severity: "error" | "warning";
  message: string;
  hint?: string;
}

/** Optional capability of a built-in instance: problems noticed while it ran (distinct messages, oldest first, at most 16). */
export interface ReportsDiagnostics {
  diagnostics(): ChipDiagnostic[];
  clearDiagnostics(): void;
}

const MAX_CHIP_DIAGNOSTICS = 16;

class DiagnosticLog {
  private readonly items: ChipDiagnostic[] = [];
  private readonly seen = new Set<string>();

  /** Keeps the diagnostic unless the same one is already there or the log is full. Returns true when it was kept. */
  add(diagnostic: ChipDiagnostic): boolean {
    const key = `${diagnostic.severity}|${diagnostic.message}`;
    if (this.seen.has(key) || this.items.length >= MAX_CHIP_DIAGNOSTICS) return false;
    this.seen.add(key);
    this.items.push(diagnostic);
    return true;
  }

  list(): ChipDiagnostic[] {
    return this.items.slice();
  }

  clear(): void {
    this.items.length = 0;
    this.seen.clear();
  }
}

type Pins = Record<string, number>;

/** An input pin masked to its width; a missing pin reads as 0. */
function pin(inputs: Pins, name: string, mask: number): number {
  return (inputs[name] ?? 0) & mask;
}

/** An instruction that reads M: a C-instruction with the `a` bit set. */
function readsMemory(instruction: number): boolean {
  return (instruction & 0x9000) === 0x9000;
}

// ---- ROM32K ------------------------------------------------------------------------------------

export class Rom32kInstance implements BuiltinInstance {
  /** The 32768 words. Unloaded words are 0, which executes as `@0`. */
  readonly words = new Uint16Array(ROM_WORDS);
  /** Words passed to the last load(). */
  length = 0;

  eval(inputs: Pins): Pins {
    return { out: this.words[pin(inputs, "address", PC_MASK)] };
  }

  /** Replaces the contents with `words` (the rest becomes 0). Throws RangeError for too many words or a word outside 0..65535. */
  load(words: ArrayLike<number>): void {
    checkProgramWords(words);
    this.words.fill(0);
    this.words.set(words, 0);
    this.length = words.length;
  }
  // No reset(): a ROM keeps its contents when the machine is reset.
}

// ---- Screen ------------------------------------------------------------------------------------

export class ScreenInstance implements BuiltinInstance {
  private readonly memory = new Uint16Array(SCREEN_WORDS);
  private pending: { address: number; value: number } | undefined;

  eval(inputs: Pins): Pins {
    return { out: this.memory[pin(inputs, "address", 0x1fff)] };
  }

  tick(inputs: Pins): void {
    this.pending = pin(inputs, "load", 1) === 1
      ? { address: pin(inputs, "address", 0x1fff), value: pin(inputs, "in", 0xffff) }
      : undefined;
  }

  tock(): void {
    if (this.pending !== undefined) this.memory[this.pending.address] = this.pending.value;
    this.pending = undefined;
  }

  reset(): void {
    this.memory.fill(0);
    this.pending = undefined;
  }

  /** One byte (0 or 1) per pixel of the 512 x 256 screen, row by row: index = y * 512 + x. */
  pixels(): Uint8Array {
    return unpackScreen(this.memory);
  }

  /** The 8192 screen words (a live view; copy before keeping). */
  words(): Uint16Array {
    return this.memory;
  }
}

// ---- Keyboard ----------------------------------------------------------------------------------

export class KeyboardInstance implements BuiltinInstance {
  private key = 0;

  eval(): Pins {
    return { out: this.key };
  }

  /** Holds a key down (code 1..65535; 0 means no key). Throws RangeError for anything else. */
  press(code: number): void {
    if (!Number.isInteger(code) || code < 0 || code > 0xffff) {
      throw new RangeError(`Key code ${code} is not a whole number from 0 to 65535.`);
    }
    this.key = code;
  }

  release(): void {
    this.key = 0;
  }

  /** Power-on state: no key is down. */
  reset(): void {
    this.key = 0;
  }
}

// ---- Memory ------------------------------------------------------------------------------------

export class MemoryInstance implements BuiltinInstance, ReportsDiagnostics {
  private readonly memory = new HackMemory();
  private readonly log = new DiagnosticLog();
  private pending: { address: number; value: number } | undefined;
  /**
   * Set by the HDL machine when the chip is part of a design: every NEW problem (same wording as
   * diagnostics()) is also passed to it, hint included, and shows up as a runtime note of the simulation.
   */
  report?: (message: string) => void;

  private note(diagnostic: ChipDiagnostic): void {
    if (this.log.add(diagnostic)) {
      this.report?.(diagnostic.hint === undefined ? diagnostic.message : `${diagnostic.message} ${diagnostic.hint}`);
    }
  }

  eval(inputs: Pins): Pins {
    const address = pin(inputs, "address", PC_MASK);
    if (memoryRegion(address) === undefined) {
      this.note({
        severity: "warning",
        message: `Memory read at address ${address}: nothing is mapped there (${MAP_DESCRIPTION}). The output is 0.`,
        hint: "Harmless if the CPU does not use M in this cycle (for example while A holds a constant); otherwise check the address.",
      });
      return { out: 0 };
    }
    return { out: this.memory.words[address] };
  }

  tick(inputs: Pins): void {
    this.pending = undefined;
    if (pin(inputs, "load", 1) === 0) return;
    const address = pin(inputs, "address", PC_MASK);
    const region = memoryRegion(address);
    if (region === undefined) {
      this.note({
        severity: "error",
        message: `Memory write to address ${address} ignored: nothing is mapped there (${MAP_DESCRIPTION}).`,
        hint: "Check the address pin: valid addresses are 0 to 24576.",
      });
      return;
    }
    if (region === "keyboard") {
      this.note({
        severity: "warning",
        message: "Memory write to address 24576 ignored: that word is the keyboard, which can only be read.",
        hint: "Only a key press changes the keyboard word.",
      });
      return;
    }
    this.pending = { address, value: pin(inputs, "in", 0xffff) };
  }

  tock(): void {
    if (this.pending !== undefined) this.memory.words[this.pending.address] = this.pending.value;
    this.pending = undefined;
  }

  /** Power-on state: RAM and screen are zero and no key is down. */
  reset(): void {
    this.memory.clear();
    this.pending = undefined;
  }

  /** Holds a key down: the keyboard word (address 24576) becomes `code`. Throws RangeError for anything but 0..65535. */
  pressKey(code: number): void {
    if (!Number.isInteger(code) || code < 0 || code > 0xffff) {
      throw new RangeError(`Key code ${code} is not a whole number from 0 to 65535.`);
    }
    this.memory.words[KEYBOARD_ADDRESS] = code;
  }

  releaseKey(): void {
    this.memory.words[KEYBOARD_ADDRESS] = 0;
  }

  /** The word at `address`, or 0 when unmapped. Reports nothing. */
  peek(address: number): number {
    return this.memory.peek(address);
  }

  /**
   * Stores a word at once, outside the clock (to prepare a test). Returns false, changing nothing, for an
   * unmapped address, the read-only keyboard word (use pressKey) or a value outside -32768..65535.
   */
  poke(address: number, value: number): boolean {
    const stored = this.memory.write(address, value);
    this.memory.clearFaults();
    return stored;
  }

  /** One byte (0 or 1) per pixel of the 512 x 256 screen, row by row: index = y * 512 + x. */
  screenPixels(): Uint8Array {
    return this.memory.pixels();
  }

  diagnostics(): ChipDiagnostic[] {
    return this.log.list();
  }

  clearDiagnostics(): void {
    this.log.clear();
  }
}

// ---- CPU ---------------------------------------------------------------------------------------

export class CpuInstance implements BuiltinInstance, CpuState {
  /** Committed registers; they change at tock. */
  a = 0;
  d = 0;
  pc = 0;
  private pending: ReturnType<typeof cpuStep> | undefined;

  /** outM and writeM read the instruction and inM; addressM and pc read only the registers. */
  eval(inputs: Pins): Pins {
    const r = cpuStep(this, pin(inputs, "instruction", 0xffff), pin(inputs, "inM", 0xffff), false);
    return { outM: r.outM, writeM: r.writeM ? 1 : 0, addressM: r.addressM, pc: this.pc };
  }

  tick(inputs: Pins): void {
    this.pending = cpuStep(this, pin(inputs, "instruction", 0xffff), pin(inputs, "inM", 0xffff), pin(inputs, "reset", 1) === 1);
  }

  tock(): void {
    const next = this.pending;
    if (next === undefined) return;
    this.a = next.a;
    this.d = next.d;
    this.pc = next.pc;
    this.pending = undefined;
  }

  /** Power-on state: A, D and pc are 0. */
  reset(): void {
    this.a = 0;
    this.d = 0;
    this.pc = 0;
    this.pending = undefined;
  }
}

// ---- Computer ----------------------------------------------------------------------------------

/**
 * CPU + ROM32K + Memory wired as in the course: the ROM is addressed by the CPU's pc, the Memory by
 * addressM, and the memory word is fed back to inM. The memory is read only for an instruction that
 * uses M, so a program that keeps a constant in A never touches unmapped addresses by accident.
 */
export class ComputerInstance implements BuiltinInstance, ReportsDiagnostics {
  readonly cpu = new CpuInstance();
  readonly rom = new Rom32kInstance();
  readonly memory = new MemoryInstance();
  /** Completed clock cycles (tocks that followed a tick). */
  cycle = 0;
  private ticked = false;
  private reporter: ((message: string) => void) | undefined;

  /** Set by the HDL machine; handed on to the Memory, so its problems become runtime notes of the simulation. */
  get report(): ((message: string) => void) | undefined {
    return this.reporter;
  }

  set report(report: ((message: string) => void) | undefined) {
    this.reporter = report;
    this.memory.report = report;
  }

  /** A Computer has no output pins. */
  eval(): Pins {
    return {};
  }

  tick(inputs: Pins): void {
    const instruction = this.rom.words[this.cpu.pc];
    const inM = readsMemory(instruction) ? this.memory.eval({ address: this.cpu.a & PC_MASK }).out : 0;
    const cpuInputs = { inM, instruction, reset: pin(inputs, "reset", 1) };
    const outputs = this.cpu.eval(cpuInputs);
    this.memory.tick({ in: outputs.outM, load: outputs.writeM, address: outputs.addressM });
    this.cpu.tick(cpuInputs);
    this.ticked = true;
  }

  tock(): void {
    this.cpu.tock();
    this.memory.tock();
    if (this.ticked) this.cycle++;
    this.ticked = false;
  }

  /** Power-on state: registers, RAM, screen and keyboard are cleared. The ROM keeps its program. */
  reset(): void {
    this.cpu.reset();
    this.memory.reset();
    this.cycle = 0;
    this.ticked = false;
  }

  /** Puts a program in ROM (see Rom32kInstance.load). */
  loadProgram(words: ArrayLike<number>): void {
    this.rom.load(words);
  }

  pressKey(code: number): void {
    this.memory.pressKey(code);
  }

  releaseKey(): void {
    this.memory.releaseKey();
  }

  /** One byte (0 or 1) per pixel of the 512 x 256 screen, row by row: index = y * 512 + x. */
  screenPixels(): Uint8Array {
    return this.memory.screenPixels();
  }

  /** The RAM, screen or keyboard word at `address`, or 0 when unmapped. */
  ramWord(address: number): number {
    return this.memory.peek(address);
  }

  /** Stores a RAM or screen word at once, outside the clock (to prepare a test). See MemoryInstance.poke. */
  setRamWord(address: number, value: number): boolean {
    return this.memory.poke(address, value);
  }

  /** The committed registers. */
  registers(): { a: number; d: number; pc: number } {
    return { a: this.cpu.a, d: this.cpu.d, pc: this.cpu.pc };
  }

  diagnostics(): ChipDiagnostic[] {
    return this.memory.diagnostics();
  }

  clearDiagnostics(): void {
    this.memory.clearDiagnostics();
  }
}

// ---- Chip descriptions and registration --------------------------------------------------------

function bus(name: string, width: number): PinSpec {
  return { name, width };
}

export const ROM32K_CHIP: BuiltinChip = {
  name: "ROM32K",
  inputs: [bus("address", 15)],
  outputs: [bus("out", 16)],
  clocked: false,
  comb: { out: ["address"] },
  doc: {
    summary: "Reference chip: 32768 words of read-only instruction memory. The word at `address` is on `out` at once. Load a program with the instance method load(words); empty words are 0.",
    pins: { address: "Which instruction word to read (0..32767).", out: "The 16-bit word stored at `address`." },
  },
  create: () => new Rom32kInstance(),
};

export const SCREEN_CHIP: BuiltinChip = {
  name: "Screen",
  inputs: [bus("in", 16), bus("load", 1), bus("address", 13)],
  outputs: [bus("out", 16)],
  clocked: true,
  comb: { out: ["address"] },
  doc: {
    summary: "Reference chip: the 8K-word screen memory, 512 x 256 pixels, 32 words per row. Behaves like an 8K RAM: `out` shows the word at `address`; when `load` is 1 the word becomes `in` after the next clock cycle. Bit 0 of a word is the leftmost of its 16 pixels; 1 is black.",
    pins: {
      in: "Value to store when `load` is 1.",
      load: "1 stores `in` at `address` at the next clock edge.",
      address: "Which screen word (0..8191).",
      out: "The word currently stored at `address`.",
    },
  },
  create: () => new ScreenInstance(),
};

export const KEYBOARD_CHIP: BuiltinChip = {
  name: "Keyboard",
  inputs: [],
  outputs: [bus("out", 16)],
  clocked: false,
  comb: { out: [] },
  doc: {
    summary: "Reference chip: the keyboard register. `out` is the code of the key being held, or 0 when no key is down. The instance method press(code) simulates a key press and release() lifts it.",
    pins: { out: "Key code, or 0." },
  },
  create: () => new KeyboardInstance(),
};

export const MEMORY_CHIP: BuiltinChip = {
  name: "Memory",
  inputs: [bus("in", 16), bus("load", 1), bus("address", 15)],
  outputs: [bus("out", 16)],
  clocked: true,
  comb: { out: ["address"] },
  doc: {
    summary: "Reference chip: the data memory of the computer. Addresses 0..16383 are RAM, 16384..24575 the screen, 24576 the keyboard (read-only). `out` shows the word at `address`; when `load` is 1 the word becomes `in` after the next clock cycle. An address above 24576 holds nothing: reads give 0 and writes are ignored, and the chip reports a diagnostic.",
    pins: {
      in: "Value to store when `load` is 1.",
      load: "1 stores `in` at `address` at the next clock edge.",
      address: "Which word (0..32767; only 0..24576 are mapped).",
      out: "The word currently at `address`.",
    },
  },
  create: () => new MemoryInstance(),
};

export const CPU_CHIP: BuiltinChip = {
  name: "CPU",
  inputs: [bus("inM", 16), bus("instruction", 16), bus("reset", 1)],
  outputs: [bus("outM", 16), bus("writeM", 1), bus("addressM", 15), bus("pc", 15)],
  clocked: true,
  comb: { outM: ["instruction", "inM"], writeM: ["instruction", "inM"], addressM: [], pc: [] },
  doc: {
    summary: "Reference chip: the Hack CPU with its A and D registers and program counter. Each clock cycle executes `instruction` (the word at ROM[pc]), reading M from `inM`. outM/writeM/addressM describe the memory write of the current instruction (addressM is the A register before the instruction); registers and pc change at the next clock edge. `reset` = 1 sends pc to 0. For an A-instruction outM is 0 (the specification leaves it open) and writeM is 0.",
    pins: {
      inM: "The memory word RAM[addressM], used when the instruction's computation uses M.",
      instruction: "The instruction to execute this cycle.",
      reset: "1 sets the pc to 0 at the next clock edge.",
      outM: "The ALU output, to be stored at addressM when writeM is 1.",
      writeM: "1 when the instruction stores its result in M.",
      addressM: "Low 15 bits of the A register (before the instruction): the memory address M refers to.",
      pc: "Address of the instruction to fetch next.",
    },
  },
  create: () => new CpuInstance(),
};

export const COMPUTER_CHIP: BuiltinChip = {
  name: "Computer",
  inputs: [bus("reset", 1)],
  outputs: [],
  clocked: true,
  comb: {},
  doc: {
    summary: "Reference chip: a complete computer, CPU + ROM32K + Memory. It has no output pins; use the instance methods loadProgram(words), pressKey(code), screenPixels() and ramWord(address) to run programs and look inside. `reset` = 1 sends the pc to 0 at the next clock edge.",
    pins: { reset: "1 restarts the program at the next clock edge." },
  },
  create: () => new ComputerInstance(),
};

/** The six chips this module provides. */
export const MACHINE_CHIPS: readonly BuiltinChip[] = [ROM32K_CHIP, SCREEN_CHIP, KEYBOARD_CHIP, MEMORY_CHIP, CPU_CHIP, COMPUTER_CHIP];

/** Adds ROM32K, Screen, Keyboard, Memory, CPU and Computer to the built-in chip registry. Safe to call more than once. */
export function registerMachineChips(): void {
  for (const chip of MACHINE_CHIPS) registerBuiltin(chip);
}
