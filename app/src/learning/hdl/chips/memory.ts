// Reference sequential chips: Bit Register RAM8 RAM64 RAM512 RAM4K RAM16K PC
// (docs/NAND_COURSE_ARCHITECTURE.md section 3). They follow the same two-phase rule as DFF: tick()
// samples the inputs, tock() makes the sampled value visible. Reads of a RAM are combinational
// (out follows `address`); writes are clocked.

import type { BuiltinChip, BuiltinInstance } from "../types";
import { bit, bus, WORD } from "./define";

/** One word of storage with a pending slot. Shared by Bit (1 bit) and Register (16 bits). */
export class WordInstance implements BuiltinInstance {
  private value = 0;
  private pending = 0;
  report?: (message: string) => void;
  constructor(private readonly mask: number) {}
  eval(): Record<string, number> { return { out: this.value }; }
  tick(inputs: Record<string, number>): void {
    this.pending = inputs.load !== 0 ? inputs.in & this.mask : this.value;
  }
  tock(): void { this.value = this.pending; }
  reset(): void { this.value = 0; this.pending = 0; }
  /** The stored value (for panels). */
  peek(): number { return this.value; }
}

export class RamInstance implements BuiltinInstance {
  private readonly words: Uint16Array;
  private pendingAddress = -1;
  private pendingValue = 0;
  report?: (message: string) => void;
  constructor(readonly size: number) {
    this.words = new Uint16Array(size);
  }
  eval(inputs: Record<string, number>): Record<string, number> {
    const address = inputs.address;
    if (address >= this.size) {
      this.report?.(`RAM address ${address} is outside 0..${this.size - 1}, so a read returned 0.`);
      return { out: 0 };
    }
    return { out: this.words[address] };
  }
  tick(inputs: Record<string, number>): void {
    this.pendingAddress = -1;
    if (inputs.load === 0) return;
    if (inputs.address >= this.size) {
      this.report?.(`RAM address ${inputs.address} is outside 0..${this.size - 1}, so a write was ignored.`);
      return;
    }
    this.pendingAddress = inputs.address;
    this.pendingValue = inputs.in & WORD;
  }
  tock(): void {
    if (this.pendingAddress >= 0) this.words[this.pendingAddress] = this.pendingValue;
    this.pendingAddress = -1;
  }
  reset(): void { this.words.fill(0); this.pendingAddress = -1; }
  /** Read a word without clocking (for memory views). */
  read(address: number): number { return address >= 0 && address < this.size ? this.words[address] : 0; }
  /** Write a word immediately, outside the clock (for loading data in tests and tools). */
  write(address: number, value: number): void {
    if (address >= 0 && address < this.size) this.words[address] = value & WORD;
  }
  /** Copy of the whole memory. */
  snapshot(): Uint16Array { return this.words.slice(); }
}

export class PcInstance implements BuiltinInstance {
  private value = 0;
  private pending = 0;
  report?: (message: string) => void;
  eval(): Record<string, number> { return { out: this.value }; }
  tick(inputs: Record<string, number>): void {
    if (inputs.reset !== 0) this.pending = 0;
    else if (inputs.load !== 0) this.pending = inputs.in & WORD;
    else if (inputs.inc !== 0) this.pending = (this.value + 1) & WORD;
    else this.pending = this.value;
  }
  tock(): void { this.value = this.pending; }
  reset(): void { this.value = 0; this.pending = 0; }
  peek(): number { return this.value; }
}

function ram(name: string, addressBits: number, words: number): BuiltinChip {
  return {
    name,
    inputs: [bus("in", 16), bit("load"), bus("address", addressBits)],
    outputs: [bus("out", 16)],
    clocked: true,
    comb: { out: ["address"] },
    doc: {
      summary: `A memory of ${words.toLocaleString("en-US")} words of 16 bits. out always shows the word at address. When load is 1 at a clock cycle, in is written to that address and shows up after the cycle.`,
      pins: {
        in: "The 16-bit value to store.", load: "1 means: write in to the word at address on this clock cycle.",
        address: `Which word to read and write, 0 to ${words - 1}.`, out: "The word currently stored at address.",
      },
    },
    create: () => new RamInstance(words),
  };
}

export const MEMORY_CHIPS: BuiltinChip[] = [
  {
    name: "Bit",
    inputs: [bit("in"), bit("load")],
    outputs: [bit("out")],
    clocked: true,
    comb: { out: [] },
    doc: {
      summary: "Remembers one bit. After a clock cycle, out holds in if load was 1, and keeps its previous value if load was 0.",
      pins: { in: "The bit to remember.", load: "1 means: take in on this clock cycle. 0 means: keep the old value.", out: "The remembered bit." },
    },
    create: () => new WordInstance(1),
  },
  {
    name: "Register",
    inputs: [bus("in", 16), bit("load")],
    outputs: [bus("out", 16)],
    clocked: true,
    comb: { out: [] },
    doc: {
      summary: "Remembers a 16-bit value. After a clock cycle, out holds in if load was 1, and keeps its previous value if load was 0.",
      pins: { in: "The 16-bit value to remember.", load: "1 means: take in on this clock cycle. 0 means: keep the old value.", out: "The remembered value." },
    },
    create: () => new WordInstance(WORD),
  },
  ram("RAM8", 3, 8),
  ram("RAM64", 6, 64),
  ram("RAM512", 9, 512),
  ram("RAM4K", 12, 4096),
  ram("RAM16K", 14, 16384),
  {
    name: "PC",
    inputs: [bus("in", 16), bit("load"), bit("inc"), bit("reset")],
    outputs: [bus("out", 16)],
    clocked: true,
    comb: { out: [] },
    doc: {
      summary: "A program counter: a 16-bit register that can reset to 0, load a new value or count up by one. If more than one control bit is 1, reset wins over load, and load wins over inc.",
      pins: {
        in: "The value to load.", load: "1 means: take in on this clock cycle.", inc: "1 means: add one on this clock cycle.",
        reset: "1 means: go back to 0 on this clock cycle.", out: "The current count.",
      },
    },
    create: () => new PcInstance(),
  },
];

