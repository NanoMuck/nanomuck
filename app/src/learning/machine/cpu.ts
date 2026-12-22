// CPU of the Hack-compatible machine: one pure step function shared by the emulator and the CPU chip,
// and the emulator (docs/NAND_COURSE_ARCHITECTURE.md section 4).
//
// cpuStep(state, instruction, inM, reset) is the ONLY place the instruction semantics live:
//   * HackComputer.step()/run() below call it once per clock cycle;
//   * the CPU chip in hdlChips.ts calls it from eval() (to read outM/writeM) and from tick()
//     (to compute the next registers), so the two can never drift apart.
//
// Semantics (exact, and the same as the hardware):
//   * A-instruction 0vvvvvvvvvvvvvvv: A = value, pc = pc + 1. D is unchanged, nothing is written.
//   * C-instruction 111accccccdddjjj: the ALU computes from D and (A when a = 0, inM when a = 1).
//     The ALU always sees the registers as they were BEFORE the instruction. Then, together:
//       - M destination: RAM[A_old] = out (the write address is the OLD A, never the new one);
//       - A destination: A = out; D destination: D = out;
//       - pc = jump taken ? A_old : pc + 1, where the jump target is A BEFORE the instruction.
//     So `AM=M-1` stores at the old A and then moves A, and `A=A+1;JMP` jumps to the old A.
//   * reset = 1 forces pc = 0 whatever the instruction says; A, D and the memory write still happen.
//   * pc is 15 bits: it wraps from 32767 to 0, and a jump uses the low 15 bits of A.

import { alu } from "./alu";
import { COMP, disassemble, PC_MASK, ROM_WORDS } from "./isa";
import {
  HackMemory, KEYBOARD_ADDRESS, MAP_DESCRIPTION, MAX_RECORDED_FAULTS, MEMORY_WORDS, type MemoryFaultKind,
} from "./memory";

export interface CpuState {
  /** Address/data register, 16 bits. */
  readonly a: number;
  /** Data register, 16 bits. */
  readonly d: number;
  /** Program counter, 15 bits. */
  readonly pc: number;
}

export interface CpuStepResult {
  /** Register values after the instruction. */
  a: number;
  d: number;
  pc: number;
  /** The `outM` pin: the ALU output for a C-instruction; 0 for an A-instruction (the value is unspecified there). */
  outM: number;
  /** The `writeM` pin: true when a C-instruction has M in its destination. */
  writeM: boolean;
  /** The `addressM` pin: the low 15 bits of A BEFORE the instruction. */
  addressM: number;
  /** True when a jump was taken (the pc was loaded from A). A reset overrides a jump, so it is false then. */
  jumped: boolean;
  /** ALU flags of a C-instruction (both 0 for an A-instruction): zero and negative. */
  zr: number;
  ng: number;
}

/**
 * One clock cycle of the CPU. Pure: reads `state`, never changes it, returns the next state and the
 * outputs. `instruction` is ROM[pc] and `inM` is RAM[addressM]; both are supplied by the caller.
 */
export function cpuStep(state: CpuState, instruction: number, inM: number, reset: boolean): CpuStepResult {
  const word = instruction & 0xffff;
  const a0 = state.a & 0xffff;
  const d0 = state.d & 0xffff;
  const pc0 = state.pc & PC_MASK;
  const addressM = a0 & PC_MASK;

  if ((word & 0x8000) === 0) {
    return {
      a: word, d: d0, pc: reset ? 0 : (pc0 + 1) & PC_MASK,
      outM: 0, writeM: false, addressM, jumped: false, zr: 0, ng: 0,
    };
  }

  // bit 12 = a, bits 11..6 = zx nx zy ny f no, bits 5..3 = A D M destinations, bits 2..0 = jump <0 =0 >0
  const y = (word & 0x1000) !== 0 ? inM & 0xffff : a0;
  const r = alu(d0, y, (word >> 11) & 1, (word >> 10) & 1, (word >> 9) & 1, (word >> 8) & 1, (word >> 7) & 1, (word >> 6) & 1);
  const taken = ((word & 4) !== 0 && r.ng === 1)
    || ((word & 2) !== 0 && r.zr === 1)
    || ((word & 1) !== 0 && r.ng === 0 && r.zr === 0);
  return {
    a: (word & 0x20) !== 0 ? r.out : a0,
    d: (word & 0x10) !== 0 ? r.out : d0,
    pc: reset ? 0 : taken ? a0 & PC_MASK : (pc0 + 1) & PC_MASK,
    outM: r.out,
    writeM: (word & 8) !== 0,
    addressM,
    jumped: taken && !reset,
    zr: r.zr,
    ng: r.ng,
  };
}

/** Throws RangeError unless `words` fits in the ROM and every word is an integer from 0 to 65535. */
export function checkProgramWords(words: ArrayLike<number>): void {
  if (words.length > ROM_WORDS) {
    throw new RangeError(`A program of ${words.length} words does not fit: the ROM holds ${ROM_WORDS}.`);
  }
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (!Number.isInteger(word) || word < 0 || word > 0xffff) {
      throw new RangeError(`Program word ${i} is ${word}, which is not a 16-bit word (0..65535).`);
    }
  }
}

/** `0;JMP`: the unconditional jump the end-of-program idiom uses. */
export const HALT_JUMP_WORD = 0xea87;

/** An unconditional jump with no destination, whatever its computation: it changes nothing but the pc. */
function isPureJump(word: number): boolean {
  return (word & 0xe03f) === 0xe007;
}

/**
 * True when the machine is stuck in the standard end-of-program loop and can never leave it:
 *   (END) @END  0;JMP        pc at @END, or at the jump with A = END
 * or a single unconditional jump to itself (A = pc). The loops read nothing and write nothing, so
 * the state can only change by an outside reset.
 */
export function isHaltedState(rom: ArrayLike<number>, pc: number, a: number): boolean {
  const word = rom[pc];
  const target = a & PC_MASK;
  if (isPureJump(word)) {
    if (target === pc) return true;
    const before = (pc - 1) & PC_MASK;
    return target === before && rom[before] === before;
  }
  return word === pc && isPureJump(rom[(pc + 1) & PC_MASK]);
}

export const TRACE_CAPACITY = 4096;
const TRACE_MASK = TRACE_CAPACITY - 1;

export interface TraceEntry {
  /** Cycle index: the value of `computer.cycle` before this instruction ran (0 for the first). */
  cycle: number;
  /** Address of the instruction. */
  pc: number;
  word: number;
  /** Canonical assembly text of `word` (see disassemble). */
  text: string;
  aBefore: number;
  aAfter: number;
  dBefore: number;
  dAfter: number;
  /**
   * Present when the instruction stored a word of RAM or screen (the new value may equal the old one);
   * absent when it stored nothing or the write was ignored (unmapped address, keyboard word).
   */
  write?: { address: number; before: number; after: number };
  jumped: boolean;
  // Additions to the architecture document's shape:
  /** The pc after the instruction. */
  pcAfter: number;
  /** RAM[A] as read, present only for a C-instruction whose computation uses M. */
  inM?: number;
  /** The ALU output, present only for a C-instruction (it is what a jump tests even when nothing is stored). */
  out?: number;
}

export type MachineFaultKind = MemoryFaultKind | "invalid-instruction";

/** A problem found while running: the machine carries on exactly as the hardware would, and says so. */
export interface MachineFault {
  kind: MachineFaultKind;
  /** Address of the instruction that caused it. */
  pc: number;
  /** Cycle index of that instruction. */
  cycle: number;
  /** The memory address involved, when there is one. */
  address?: number;
  message: string;
  hint: string;
}

export type StopReason = "maxCycles" | "halted" | "breakpoint" | "stopAtPc" | "until" | "fault" | "endOfProgram";

export interface RunOptions {
  /** Stop once the machine reaches the end-of-program loop (see isHaltedState). Default true. */
  stopWhenHalted?: boolean;
  /** Stop after the step that makes the pc equal this address (that instruction has not run yet). */
  stopAtPc?: number;
  /** Stop at the first fault. Default true. */
  stopOnFault?: boolean;
  /** Stop after a step that lands on an address in `breakpoints`. Default true. */
  useBreakpoints?: boolean;
  /** Stop once the pc is at or beyond this address (used to notice a program that runs off its end). */
  endOfProgram?: number;
}

export interface RunResult {
  /** Cycles executed by this call. */
  cycles: number;
  reason: StopReason;
}

export interface ComputerSnapshot {
  a: number;
  d: number;
  pc: number;
  cycle: number;
  /** A copy of all 24577 mapped words (RAM, screen, keyboard). */
  ram: Uint16Array;
  /** A copy of the 32768 ROM words; present only when requested. */
  rom?: Uint16Array;
  programLength: number;
}

const FLAG_JUMPED = 1;
const FLAG_WROTE = 2;
const FLAG_READ_M = 4;
const FLAG_C = 8;

// 1 for the seven bits `a c1..c6` of each of the 28 valid computations.
const COMP_VALID = new Uint8Array(128);
for (const bits of Object.values(COMP)) COMP_VALID[bits] = 1;

const TEXT_CACHE: Array<string | undefined> = new Array<string | undefined>(65536);
function textOf(word: number): string {
  let text = TEXT_CACHE[word];
  if (text === undefined) {
    text = disassemble(word);
    TEXT_CACHE[word] = text;
  }
  return text;
}


function describeA(a: number): string {
  return a > 0x7fff
    ? `A was ${a}; only its low 15 bits (${a & 0x7fff}) form the address`
    : `A was ${a}`;
}

export class HackComputer implements CpuState {
  /** The 32768-word instruction ROM. Words past the program are 0, which executes as `@0`. */
  readonly rom = new Uint16Array(ROM_WORDS);
  /** RAM, screen and keyboard (see memory.ts). */
  readonly memory = new HackMemory();
  a = 0;
  d = 0;
  pc = 0;
  /** Completed cycles since the last restart(). */
  cycle = 0;
  /** Words passed to the last loadProgram(). */
  programLength = 0;
  /** Addresses where run() stops (after a step that lands on one). */
  readonly breakpoints = new Set<number>();
  /** The first MAX_RECORDED_FAULTS faults since the last restart()/clearFaults(). */
  readonly faults: MachineFault[] = [];
  /** All faults since the last restart()/clearFaults(), including unrecorded ones. */
  faultCount = 0;

  // Trace ring buffer as parallel typed arrays: recording a cycle allocates nothing.
  private readonly tCycle = new Float64Array(TRACE_CAPACITY);
  private readonly tPc = new Uint16Array(TRACE_CAPACITY);
  private readonly tWord = new Uint16Array(TRACE_CAPACITY);
  private readonly tA0 = new Uint16Array(TRACE_CAPACITY);
  private readonly tA1 = new Uint16Array(TRACE_CAPACITY);
  private readonly tD0 = new Uint16Array(TRACE_CAPACITY);
  private readonly tD1 = new Uint16Array(TRACE_CAPACITY);
  private readonly tPcAfter = new Uint16Array(TRACE_CAPACITY);
  private readonly tInM = new Uint16Array(TRACE_CAPACITY);
  private readonly tOut = new Uint16Array(TRACE_CAPACITY);
  private readonly tWriteAddress = new Uint16Array(TRACE_CAPACITY);
  private readonly tWriteBefore = new Uint16Array(TRACE_CAPACITY);
  private readonly tWriteAfter = new Uint16Array(TRACE_CAPACITY);
  private readonly tFlags = new Uint8Array(TRACE_CAPACITY);
  private traceHead = 0;
  private traceCount = 0;

  constructor(program?: ArrayLike<number>) {
    if (program !== undefined) this.loadProgram(program);
  }

  /** The mapped words: RAM 0..16383, screen 16384..24575, keyboard 24576. Same array as `memory.words`. */
  get ram(): Uint16Array {
    return this.memory.words;
  }

  /** True when the machine is in the end-of-program loop (see isHaltedState). */
  get halted(): boolean {
    return isHaltedState(this.rom, this.pc, this.a);
  }

  /** Code of the key being held, or 0. */
  get keyboard(): number {
    return this.memory.keyboard;
  }

  /**
   * Copies a program into ROM (the rest of ROM becomes 0). Does not touch the registers, RAM or pc;
   * call reset() or restart() to start it. Throws RangeError for more than 32768 words or a word that
   * is not an integer from 0 to 65535.
   */
  loadProgram(words: ArrayLike<number>): void {
    checkProgramWords(words);
    this.rom.fill(0);
    this.rom.set(words, 0);
    this.programLength = words.length;
  }

  /** The machine's reset line: the pc goes back to 0. A, D, RAM, ROM, the cycle count and the trace are untouched. */
  reset(): void {
    this.pc = 0;
  }

  /** Back to power-on: A, D, pc, cycle count, RAM, screen, keyboard, faults and trace are cleared. ROM and breakpoints stay. */
  restart(): void {
    this.a = 0;
    this.d = 0;
    this.pc = 0;
    this.cycle = 0;
    this.memory.clear();
    this.clearFaults();
    this.clearTrace();
  }

  clearFaults(): void {
    this.faults.length = 0;
    this.faultCount = 0;
  }

  clearTrace(): void {
    this.traceHead = 0;
    this.traceCount = 0;
  }

  /** Holds a key down: the keyboard word becomes `code` (an integer 0..65535). */
  pressKey(code: number): void {
    if (!Number.isInteger(code) || code < 0 || code > 0xffff) {
      throw new RangeError(`Key code ${code} is not a whole number from 0 to 65535.`);
    }
    this.memory.words[KEYBOARD_ADDRESS] = code;
  }

  /** Releases the key: the keyboard word becomes 0. */
  release(): void {
    this.memory.words[KEYBOARD_ADDRESS] = 0;
  }

  /** The RAM/screen/keyboard word at `address`, or 0 when unmapped (never records a fault). */
  ramWord(address: number): number {
    return this.memory.peek(address);
  }

  /** The 8192 screen words (a live view; copy before keeping). */
  screenWords(): Uint16Array {
    return this.memory.screen;
  }

  /** One byte (0 or 1) per pixel of the 512 x 256 screen, row by row: index = y * 512 + x. */
  screenPixels(): Uint8Array {
    return this.memory.pixels();
  }

  /** 1 when the pixel is black. Pixels outside the screen read as 0. */
  pixel(x: number, y: number): number {
    return this.memory.pixel(x, y);
  }

  /** True when at least one pixel is black. */
  screenNonZero(): boolean {
    return !this.memory.screenIsBlank();
  }

  addBreakpoint(address: number): void {
    if (!Number.isInteger(address) || address < 0 || address >= ROM_WORDS) {
      throw new RangeError(`A breakpoint address must be a whole number from 0 to ${ROM_WORDS - 1}, got ${address}.`);
    }
    this.breakpoints.add(address);
  }

  removeBreakpoint(address: number): void {
    this.breakpoints.delete(address);
  }

  clearBreakpoints(): void {
    this.breakpoints.clear();
  }

  /** Executes one instruction and returns what it did. A fault does not stop the step; it is recorded in `faults`. */
  step(): TraceEntry {
    this.execute();
    return this.entryAt((this.traceHead - 1) & TRACE_MASK);
  }

  /**
   * Runs up to `maxCycles` instructions. After every instruction the stop conditions are checked in
   * this order: fault, `until(computer)`, breakpoint, `stopAtPc`, `endOfProgram`, end-of-program
   * loop (halted). Before the first instruction only `halted` and `endOfProgram` are checked, so a
   * run that starts on a breakpoint or on `stopAtPc` executes at least once. Returns the cycles executed and why it stopped.
   */
  run(maxCycles: number, until?: (computer: HackComputer) => boolean, options: RunOptions = {}): RunResult {
    if (!Number.isInteger(maxCycles) || maxCycles < 0) {
      throw new RangeError(`maxCycles must be a whole number of 0 or more, got ${maxCycles}.`);
    }
    const stopWhenHalted = options.stopWhenHalted ?? true;
    const stopOnFault = options.stopOnFault ?? true;
    const useBreakpoints = options.useBreakpoints ?? true;
    const stopAtPc = options.stopAtPc;
    const endOfProgram = options.endOfProgram;
    if (maxCycles === 0) return { cycles: 0, reason: "maxCycles" };
    if (stopWhenHalted && this.halted) return { cycles: 0, reason: "halted" };
    if (endOfProgram !== undefined && this.pc >= endOfProgram) return { cycles: 0, reason: "endOfProgram" };

    const faultsBefore = this.faultCount;
    const rom = this.rom;
    let executed = 0;
    while (executed < maxCycles) {
      this.execute();
      executed++;
      if (stopOnFault && this.faultCount !== faultsBefore) return { cycles: executed, reason: "fault" };
      if (until !== undefined && until(this)) return { cycles: executed, reason: "until" };
      const pc = this.pc;
      if (useBreakpoints && this.breakpoints.size > 0 && this.breakpoints.has(pc)) return { cycles: executed, reason: "breakpoint" };
      if (stopAtPc !== undefined && pc === stopAtPc) return { cycles: executed, reason: "stopAtPc" };
      if (endOfProgram !== undefined && pc >= endOfProgram) return { cycles: executed, reason: "endOfProgram" };
      if (stopWhenHalted) {
        // Cheap pre-test: only a pure jump or an `@pc` can start the end-of-program loop.
        const word = rom[pc];
        if (((word & 0xe03f) === 0xe007 || word === pc) && isHaltedState(rom, pc, this.a)) {
          return { cycles: executed, reason: "halted" };
        }
      }
    }
    return { cycles: executed, reason: "maxCycles" };
  }

  /** The most recent `count` trace entries (default: all kept, at most TRACE_CAPACITY), oldest first. */
  trace(count: number = TRACE_CAPACITY): TraceEntry[] {
    const n = Math.min(Math.max(0, Math.trunc(count)), this.traceCount);
    const entries: TraceEntry[] = [];
    for (let i = n; i > 0; i--) entries.push(this.entryAt((this.traceHead - i) & TRACE_MASK));
    return entries;
  }

  /** How many entries the trace holds right now (at most TRACE_CAPACITY). */
  get traceLength(): number {
    return this.traceCount;
  }

  /** Copies the registers, cycle count and memory (and the ROM when asked) so restore() can return to this moment. */
  snapshot(options: { includeRom?: boolean } = {}): ComputerSnapshot {
    const snapshot: ComputerSnapshot = {
      a: this.a, d: this.d, pc: this.pc, cycle: this.cycle,
      ram: this.memory.words.slice(), programLength: this.programLength,
    };
    if (options.includeRom) snapshot.rom = this.rom.slice();
    return snapshot;
  }

  /**
   * Returns to a snapshot. The trace is cleared (it described a different future), faults are cleared,
   * breakpoints are kept. Throws RangeError for a snapshot whose arrays have the wrong size.
   */
  restore(snapshot: ComputerSnapshot): void {
    if (snapshot.ram.length !== MEMORY_WORDS) {
      throw new RangeError(`Snapshot memory has ${snapshot.ram.length} words; expected ${MEMORY_WORDS}.`);
    }
    if (snapshot.rom !== undefined && snapshot.rom.length !== ROM_WORDS) {
      throw new RangeError(`Snapshot ROM has ${snapshot.rom.length} words; expected ${ROM_WORDS}.`);
    }
    this.memory.words.set(snapshot.ram);
    if (snapshot.rom !== undefined) {
      this.rom.set(snapshot.rom);
      this.programLength = snapshot.programLength;
    }
    this.a = snapshot.a & 0xffff;
    this.d = snapshot.d & 0xffff;
    this.pc = snapshot.pc & PC_MASK;
    this.cycle = snapshot.cycle;
    this.memory.clearFaults();
    this.clearFaults();
    this.clearTrace();
  }

  // ---- internals ---------------------------------------------------------------------------------

  /** One clock cycle: fetch, cpuStep, apply the memory write, record the trace. */
  private execute(): void {
    const pc = this.pc;
    const word = this.rom[pc];
    const a0 = this.a;
    const d0 = this.d;
    const words = this.memory.words;
    let inM = 0;
    let flags = 0;

    if ((word & 0x8000) !== 0) {
      flags = FLAG_C;
      if ((word & 0xe000) !== 0xe000 || COMP_VALID[(word >> 6) & 0x7f] === 0) this.invalidInstruction(pc, word);
      if ((word & 0x1000) !== 0) {
        flags |= FLAG_READ_M;
        const address = a0 & PC_MASK;
        if (address < MEMORY_WORDS) inM = words[address];
        else this.memoryFault("read-unmapped", pc, word, a0, address);
      }
    }

    const r = cpuStep(this, word, inM, false);

    let writeAddress = 0;
    let writeBefore = 0;
    let writeAfter = 0;
    if (r.writeM) {
      const address = r.addressM;
      if (address < KEYBOARD_ADDRESS) {
        writeAddress = address;
        writeBefore = words[address];
        writeAfter = r.outM;
        words[address] = r.outM;
        flags |= FLAG_WROTE;
      } else if (address === KEYBOARD_ADDRESS) {
        this.memoryFault("write-keyboard", pc, word, a0, address);
      } else {
        this.memoryFault("write-unmapped", pc, word, a0, address);
      }
    }
    if (r.jumped) flags |= FLAG_JUMPED;

    this.a = r.a;
    this.d = r.d;
    this.pc = r.pc;

    const slot = this.traceHead;
    this.tCycle[slot] = this.cycle;
    this.tPc[slot] = pc;
    this.tWord[slot] = word;
    this.tA0[slot] = a0;
    this.tA1[slot] = r.a;
    this.tD0[slot] = d0;
    this.tD1[slot] = r.d;
    this.tPcAfter[slot] = r.pc;
    this.tInM[slot] = inM;
    this.tOut[slot] = r.outM;
    this.tWriteAddress[slot] = writeAddress;
    this.tWriteBefore[slot] = writeBefore;
    this.tWriteAfter[slot] = writeAfter;
    this.tFlags[slot] = flags;
    this.traceHead = (slot + 1) & TRACE_MASK;
    if (this.traceCount < TRACE_CAPACITY) this.traceCount++;
    this.cycle++;
  }

  private entryAt(slot: number): TraceEntry {
    const flags = this.tFlags[slot];
    const word = this.tWord[slot];
    const entry: TraceEntry = {
      cycle: this.tCycle[slot],
      pc: this.tPc[slot],
      word,
      text: textOf(word),
      aBefore: this.tA0[slot],
      aAfter: this.tA1[slot],
      dBefore: this.tD0[slot],
      dAfter: this.tD1[slot],
      jumped: (flags & FLAG_JUMPED) !== 0,
      pcAfter: this.tPcAfter[slot],
    };
    if ((flags & FLAG_WROTE) !== 0) {
      entry.write = {
        address: this.tWriteAddress[slot],
        before: this.tWriteBefore[slot],
        after: this.tWriteAfter[slot],
      };
    }
    if ((flags & FLAG_READ_M) !== 0) entry.inM = this.tInM[slot];
    if ((flags & FLAG_C) !== 0) entry.out = this.tOut[slot];
    return entry;
  }

  private addFault(fault: MachineFault): void {
    this.faultCount++;
    if (this.faults.length < MAX_RECORDED_FAULTS) this.faults.push(fault);
  }

  private invalidInstruction(pc: number, word: number): void {
    const bits = word.toString(2).padStart(16, "0");
    this.addFault({
      kind: "invalid-instruction", pc, cycle: this.cycle,
      message: `The word at address ${pc} (${bits}) is not a valid Hack instruction, but it was executed as a C-instruction.`,
      hint: "A C-instruction is 111 a cccccc ddd jjj with a computation from the table. The word may be data that the program ran into, or the tool that produced it has a bug.",
    });
  }

  private memoryFault(kind: "read-unmapped" | "write-unmapped" | "write-keyboard", pc: number, word: number, a0: number, address: number): void {
    const text = textOf(word);
    let message: string;
    let hint: string;
    if (kind === "read-unmapped") {
      message = `Instruction ${pc} (${text}) read address ${address}, but nothing is mapped there (${MAP_DESCRIPTION}). The read returned 0.`;
      hint = `M means RAM[A]. ${describeA(a0)}. Check the @ instruction before this one.`;
    } else if (kind === "write-unmapped") {
      message = `Instruction ${pc} (${text}) wrote to address ${address}, but nothing is mapped there (${MAP_DESCRIPTION}). The write was ignored.`;
      hint = `M means RAM[A]. ${describeA(a0)}. Check the @ instruction before this one.`;
    } else {
      message = `Instruction ${pc} (${text}) tried to write the keyboard word (address 24576), which a program can only read. The write was ignored.`;
      hint = "Read the keyboard with @KBD and D=M. To clear a variable, use the address of that variable instead.";
    }
    this.addFault({ kind, pc, cycle: this.cycle, address, message, hint });
  }
}
