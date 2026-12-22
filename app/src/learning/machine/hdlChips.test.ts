// Tests of the machine's HDL chips (hdlChips.ts): ROM32K, Screen, Keyboard, Memory, CPU, Computer.
//
// The chips are driven DIRECTLY through the BuiltinInstance protocol (eval / tick / tock / reset) with
// hand-written instruction sequences. Expected values come from three places that do not share code with
// the chips: numbers worked out by hand from the specification (the instruction words below were
// assembled by hand, see golden.test.ts for the derivation of the fields), the independent reference
// interpreter in testSupport.ts, and the own oracles of small test programs. The Computer is also compared
// with HackComputer, which proves the chips and the emulator cannot drift apart.
//
// These tests use only hdl/types.ts (the registry and the instance protocol). Running the chips inside a
// design built by the HDL engine is hdlChips.engine.test.ts.

import { describe, expect, it } from "vitest";
import { checkBuiltinDefinition, getBuiltin, type BuiltinInstance } from "../hdl/types";
import { ASM_SOLUTIONS, describeWithSolutions } from "../testSolutions";
import { assemble } from "./assembler";
import { HackComputer, cpuStep, type CpuState, type CpuStepResult } from "./cpu";
import {
  COMPUTER_CHIP, CPU_CHIP, KEYBOARD_CHIP, MACHINE_CHIPS, MEMORY_CHIP, ROM32K_CHIP, SCREEN_CHIP,
  registerMachineChips,
  type ChipDiagnostic, type ComputerInstance, type CpuInstance, type KeyboardInstance, type MemoryInstance,
  type Rom32kInstance, type ScreenInstance,
} from "./hdlChips";
import { KEYBOARD_ADDRESS, MEMORY_WORDS, SCREEN_BASE } from "./memory";
import { createRng } from "./prng";
import type { TestProgram } from "./programFamilies";
import { TEST_PROGRAMS } from "./testPrograms";
import { allSpecCInstructions, refStep } from "./testSupport";

// ---- Instruction words, assembled by hand ---------------------------------------------------------------
// layout: A-instruction 0vvv vvvv vvvv vvvv; C-instruction 111a cccc ccdd djjj
const AT_0 = 0x0000;
const AT_2 = 0x0002;
const AT_3 = 0x0003;
const AT_5 = 0x0005;
const AT_7 = 0x0007;
const AT_10 = 0x000a;
const AT_100 = 0x0064;
const D_EQ_A = 0xec10; //     111 0 110000 010 000  D=A
const D_EQ_D_PLUS_A = 0xe090; // 111 0 000010 010 000  D=D+A
const M_EQ_D = 0xe308; //     111 0 001100 001 000  M=D
const D_EQ_M = 0xfc10; //     111 1 110000 010 000  D=M
const AM_EQ_M_MINUS_1 = 0xfca8; // 111 1 110010 101 000  AM=M-1
const M_EQ_MINUS_1 = 0xee88; // 111 0 111010 001 000  M=-1
const D_EQ_MINUS_1 = 0xee90; // 111 0 111010 010 000  D=-1
const D_JGT = 0xe301; //      111 0 001100 000 001  D;JGT
const D_JLT = 0xe304; //      111 0 001100 000 100  D;JLT
const D_JLE = 0xe306; //      111 0 001100 000 110  D;JLE
const A_PLUS_1_JMP_A = 0xede7; // 111 0 110111 100 111  A=A+1;JMP
const JMP = 0xea87; //        111 0 101010 000 111  0;JMP

type Pins = Record<string, number>;

/** One full clock cycle through the instance protocol. */
function clock(chip: BuiltinInstance, inputs: Pins): void {
  chip.tick?.(inputs);
  chip.tock?.();
}

function pinList(pins: ReadonlyArray<{ name: string; width: number }>): string {
  return pins.map((p) => `${p.name}[${p.width}]`).join(" ");
}

// ---- Registration and descriptions -----------------------------------------------------------------------

describe("machine chips: registration and descriptions", () => {
  it("registerMachineChips adds the six chips to the registry and can be called again", () => {
    registerMachineChips();
    registerMachineChips();
    for (const name of ["ROM32K", "Screen", "Keyboard", "Memory", "CPU", "Computer"]) {
      expect(getBuiltin(name), name).toBeDefined();
      expect(getBuiltin(name)?.name).toBe(name);
    }
    expect(MACHINE_CHIPS.map((chip) => chip.name)).toEqual(["ROM32K", "Screen", "Keyboard", "Memory", "CPU", "Computer"]);
    expect(getBuiltin("CPU")).toBe(CPU_CHIP);
    expect(getBuiltin("Computer")).toBe(COMPUTER_CHIP);
  });

  it("pins and clocking are exactly those of the specification", () => {
    const spec: Record<string, { inputs: string; outputs: string; clocked: boolean }> = {
      ROM32K: { inputs: "address[15]", outputs: "out[16]", clocked: false },
      Screen: { inputs: "in[16] load[1] address[13]", outputs: "out[16]", clocked: true },
      Keyboard: { inputs: "", outputs: "out[16]", clocked: false },
      Memory: { inputs: "in[16] load[1] address[15]", outputs: "out[16]", clocked: true },
      CPU: { inputs: "inM[16] instruction[16] reset[1]", outputs: "outM[16] writeM[1] addressM[15] pc[15]", clocked: true },
      Computer: { inputs: "reset[1]", outputs: "", clocked: true },
    };
    for (const chip of MACHINE_CHIPS) {
      expect(pinList(chip.inputs), `${chip.name} inputs`).toBe(spec[chip.name].inputs);
      expect(pinList(chip.outputs), `${chip.name} outputs`).toBe(spec[chip.name].outputs);
      expect(chip.clocked, `${chip.name} clocked`).toBe(spec[chip.name].clocked);
    }
  });

  it("combinational dependency maps are exactly the ones in the architecture document", () => {
    // docs/NAND_COURSE_ARCHITECTURE.md section 2: CPU.outM/writeM read instruction and inM, CPU.addressM
    // and CPU.pc read nothing, Memory.out reads address; ROM32K.out reads address; Screen is a RAM.
    expect(ROM32K_CHIP.comb).toEqual({ out: ["address"] });
    expect(SCREEN_CHIP.comb).toEqual({ out: ["address"] });
    expect(KEYBOARD_CHIP.comb).toEqual({ out: [] });
    expect(MEMORY_CHIP.comb).toEqual({ out: ["address"] });
    expect(CPU_CHIP.comb).toEqual({ outM: ["instruction", "inM"], writeM: ["instruction", "inM"], addressM: [], pc: [] });
    expect(COMPUTER_CHIP.comb).toEqual({});
    // reset is never combinational: it only acts at the clock edge
    expect(Object.values(CPU_CHIP.comb ?? {}).flat()).not.toContain("reset");
  });

  it("every chip passes the registry's definition check and documents itself, pin by pin, as a reference chip", () => {
    for (const chip of MACHINE_CHIPS) {
      expect(checkBuiltinDefinition(chip), chip.name).toBeUndefined();
      expect(chip.doc.summary.startsWith("Reference chip:"), chip.name).toBe(true);
      expect(chip.doc.summary.length, chip.name).toBeGreaterThan(60);
      const pins = [...chip.inputs, ...chip.outputs].map((p) => p.name).sort();
      expect(Object.keys(chip.doc.pins).sort(), `${chip.name} documented pins`).toEqual(pins);
      for (const [name, text] of Object.entries(chip.doc.pins)) expect(text.length, `${chip.name}.${name}`).toBeGreaterThan(10);
    }
  });

  it("create() gives an independent instance every time", () => {
    for (const chip of MACHINE_CHIPS) expect(chip.create(), chip.name).not.toBe(chip.create());
    const one = MEMORY_CHIP.create() as MemoryInstance;
    const two = MEMORY_CHIP.create() as MemoryInstance;
    clock(one, { in: 9, load: 1, address: 3 });
    expect(one.peek(3)).toBe(9);
    expect(two.peek(3)).toBe(0);
  });
});

// ---- ROM32K ----------------------------------------------------------------------------------------------

describe("ROM32K", () => {
  it("shows the word at the address at once, and 0 where nothing was loaded", () => {
    const rom = ROM32K_CHIP.create() as Rom32kInstance;
    expect(rom.eval({ address: 0 })).toEqual({ out: 0 });
    rom.load([AT_2, D_EQ_A, M_EQ_D]);
    expect(rom.length).toBe(3);
    expect(rom.eval({ address: 0 })).toEqual({ out: 2 });
    expect(rom.eval({ address: 1 })).toEqual({ out: 0xec10 });
    expect(rom.eval({ address: 2 })).toEqual({ out: 0xe308 });
    expect(rom.eval({ address: 3 })).toEqual({ out: 0 });
    expect(rom.eval({ address: 32767 })).toEqual({ out: 0 });
  });

  it("holds exactly 32768 words: the last one is at address 32767", () => {
    const rom = ROM32K_CHIP.create() as Rom32kInstance;
    const words = new Uint16Array(32768);
    words[0] = 0xffff;
    words[32767] = 0x1234;
    rom.load(words);
    expect(rom.length).toBe(32768);
    expect(rom.eval({ address: 32767 })).toEqual({ out: 0x1234 });
    expect(rom.eval({ address: 0 })).toEqual({ out: 0xffff });
    expect(rom.eval({ address: 32766 })).toEqual({ out: 0 });
  });

  it("load replaces everything: a shorter program leaves no words of the old one behind", () => {
    const rom = ROM32K_CHIP.create() as Rom32kInstance;
    rom.load([1, 2, 3, 4, 5]);
    rom.load([9, 8]);
    expect(rom.length).toBe(2);
    expect([0, 1, 2, 3, 4].map((address) => rom.eval({ address }).out)).toEqual([9, 8, 0, 0, 0]);
  });

  it("refuses a program that is too long or has a word outside 0..65535, and keeps what it had", () => {
    const rom = ROM32K_CHIP.create() as Rom32kInstance;
    rom.load([7, 7, 7]);
    expect(() => rom.load(new Array<number>(32769).fill(0))).toThrow(/does not fit: the ROM holds 32768/);
    expect(() => rom.load([1, 65536])).toThrow(/Program word 1 is 65536/);
    expect(() => rom.load([-1])).toThrow(RangeError);
    expect(() => rom.load([1.5])).toThrow(RangeError);
    expect(rom.length).toBe(3);
    expect(rom.eval({ address: 2 })).toEqual({ out: 7 });
  });

  it("is purely combinational: it has no tick, tock or reset, so a machine reset keeps the program", () => {
    const rom = ROM32K_CHIP.create();
    expect(rom.tick).toBeUndefined();
    expect(rom.tock).toBeUndefined();
    expect(rom.reset).toBeUndefined();
  });

  it("out depends on the address alone, and the address is 15 bits", () => {
    const rom = ROM32K_CHIP.create() as Rom32kInstance;
    rom.load([11, 22, 33]);
    expect(rom.eval({ address: 1, in: 5, load: 1 })).toEqual({ out: 22 });
    expect(rom.eval({ address: 1 + 32768 })).toEqual({ out: 22 }); // a 16th bit cannot reach a 15-bit pin; it is cut off
  });
});

// ---- Screen ----------------------------------------------------------------------------------------------

describe("Screen", () => {
  it("behaves like an 8K RAM: between tick and tock the old word is shown, after the tock the new one", () => {
    const screen = SCREEN_CHIP.create();
    screen.tick?.({ in: 0x1234, load: 1, address: 5 });
    expect(screen.eval({ address: 5 })).toEqual({ out: 0 });
    screen.tock?.();
    expect(screen.eval({ address: 5 })).toEqual({ out: 0x1234 });
    expect(screen.eval({ address: 6 })).toEqual({ out: 0 });
    expect(screen.eval({ address: 4 })).toEqual({ out: 0 });
  });

  it("load = 0 writes nothing; load = 1 at the last word (8191) works", () => {
    const screen = SCREEN_CHIP.create();
    clock(screen, { in: 0xffff, load: 0, address: 7 });
    expect(screen.eval({ address: 7 })).toEqual({ out: 0 });
    clock(screen, { in: 0xabcd, load: 1, address: 8191 });
    expect(screen.eval({ address: 8191 })).toEqual({ out: 0xabcd });
  });

  it("what the tick sampled is what the tock stores, whatever the pins say in between", () => {
    const screen = SCREEN_CHIP.create();
    screen.tick?.({ in: 1, load: 1, address: 10 });
    screen.eval({ address: 11 });
    screen.tock?.();
    expect(screen.eval({ address: 10 })).toEqual({ out: 1 });
    expect(screen.eval({ address: 11 })).toEqual({ out: 0 });
    // a tock without a tick stores nothing more
    screen.tock?.();
    expect(screen.eval({ address: 10 })).toEqual({ out: 1 });
  });

  it("pixel layout: bit 0 is the leftmost pixel of its word, 32 words per row, 1 is black", () => {
    const screen = SCREEN_CHIP.create() as ScreenInstance;
    clock(screen, { in: 0x0001, load: 1, address: 0 }); //    x=0, y=0
    clock(screen, { in: 0x8000, load: 1, address: 1 }); //    x=16+15=31, y=0
    clock(screen, { in: 0x0002, load: 1, address: 32 }); //   y=1, x=1
    clock(screen, { in: 0xffff, load: 1, address: 8191 }); // y=255, x=496..511
    const pixels = screen.pixels();
    expect(pixels).toHaveLength(512 * 256);
    const at = (x: number, y: number): number => pixels[y * 512 + x];
    expect([at(0, 0), at(1, 0), at(30, 0), at(31, 0)]).toEqual([1, 0, 0, 1]);
    expect([at(0, 1), at(1, 1), at(2, 1)]).toEqual([0, 1, 0]);
    expect(at(495, 255)).toBe(0);
    for (let x = 496; x < 512; x++) expect(at(x, 255), `x=${x}`).toBe(1);
    let black = 0;
    for (const p of pixels) black += p;
    expect(black).toBe(1 + 1 + 1 + 16);
  });

  it("words() is a live 8192-word view and reset() clears the screen", () => {
    const screen = SCREEN_CHIP.create() as ScreenInstance;
    const words = screen.words();
    expect(words).toHaveLength(8192);
    clock(screen, { in: 77, load: 1, address: 100 });
    expect(words[100]).toBe(77);
    screen.reset?.();
    expect(words[100]).toBe(0);
    expect(screen.pixels().every((p) => p === 0)).toBe(true);
  });

  it("the address is 13 bits: a wider value is cut off, never an out-of-range access", () => {
    const screen = SCREEN_CHIP.create();
    clock(screen, { in: 5, load: 1, address: 3 });
    expect(screen.eval({ address: 3 + 8192 })).toEqual({ out: 5 });
    clock(screen, { in: 6, load: 1, address: 4 + 8192 });
    expect(screen.eval({ address: 4 })).toEqual({ out: 6 });
  });
});

// ---- Keyboard --------------------------------------------------------------------------------------------

describe("Keyboard", () => {
  it("shows 0 until a key is pressed, then its code, then 0 after the release", () => {
    const keyboard = KEYBOARD_CHIP.create() as KeyboardInstance;
    expect(keyboard.eval()).toEqual({ out: 0 });
    keyboard.press(65);
    expect(keyboard.eval()).toEqual({ out: 65 });
    keyboard.press(0xffff);
    expect(keyboard.eval()).toEqual({ out: 65535 });
    keyboard.release();
    expect(keyboard.eval()).toEqual({ out: 0 });
  });

  it("press rejects anything that is not a whole number from 0 to 65535", () => {
    const keyboard = KEYBOARD_CHIP.create() as KeyboardInstance;
    keyboard.press(130);
    for (const bad of [-1, 65536, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => keyboard.press(bad), String(bad)).toThrow(/not a whole number from 0 to 65535/);
    }
    expect(keyboard.eval()).toEqual({ out: 130 });
  });

  it("is not clocked, and a machine reset releases the key", () => {
    const chip: BuiltinInstance = KEYBOARD_CHIP.create();
    expect(chip.tick).toBeUndefined();
    expect(chip.tock).toBeUndefined();
    (chip as KeyboardInstance).press(32);
    expect(chip.eval({})).toEqual({ out: 32 });
    chip.reset?.();
    expect(chip.eval({})).toEqual({ out: 0 });
  });
});

// ---- Memory ----------------------------------------------------------------------------------------------

describe("Memory", () => {
  const fresh = (): MemoryInstance => MEMORY_CHIP.create() as MemoryInstance;
  const read = (chip: BuiltinInstance, address: number): number => chip.eval({ address }).out;

  it("RAM: a write shows after the tock, not before; the first and the last RAM word both work", () => {
    const memory = fresh();
    memory.tick?.({ in: 0xbeef, load: 1, address: 0 });
    expect(read(memory, 0)).toBe(0);
    memory.tock?.();
    expect(read(memory, 0)).toBe(0xbeef);
    clock(memory, { in: 0x0001, load: 1, address: 16383 });
    expect(read(memory, 16383)).toBe(1);
    expect(read(memory, 16382)).toBe(0);
    expect(read(memory, 1)).toBe(0);
    expect(memory.diagnostics()).toEqual([]);
  });

  it("the screen is words 16384..24575 of the same memory, and the pixels come from them", () => {
    const memory = fresh();
    clock(memory, { in: 0x0001, load: 1, address: SCREEN_BASE }); // top-left pixel
    clock(memory, { in: 0x8000, load: 1, address: 24575 }); //       bottom-right pixel
    expect(read(memory, 16384)).toBe(1);
    expect(read(memory, 24575)).toBe(0x8000);
    const pixels = memory.screenPixels();
    expect(pixels[0]).toBe(1);
    expect(pixels[256 * 512 - 1]).toBe(1);
    expect(pixels.reduce((sum, p) => sum + p, 0)).toBe(2);
  });

  it("the keyboard is word 24576: pressKey shows up there, a program write is ignored with a warning", () => {
    const memory = fresh();
    expect(read(memory, KEYBOARD_ADDRESS)).toBe(0);
    memory.pressKey(65);
    expect(read(memory, KEYBOARD_ADDRESS)).toBe(65);
    clock(memory, { in: 1, load: 1, address: KEYBOARD_ADDRESS });
    expect(read(memory, KEYBOARD_ADDRESS)).toBe(65);
    expect(memory.diagnostics()).toEqual<ChipDiagnostic[]>([{
      severity: "warning",
      message: "Memory write to address 24576 ignored: that word is the keyboard, which can only be read.",
      hint: "Only a key press changes the keyboard word.",
    }]);
    memory.releaseKey();
    expect(read(memory, KEYBOARD_ADDRESS)).toBe(0);
    expect(() => memory.pressKey(70000)).toThrow(RangeError);
  });

  it("an address above 24576 holds nothing: a read gives 0 with a warning, a write is ignored with an error", () => {
    const memory = fresh();
    expect(read(memory, 24577)).toBe(0);
    expect(read(memory, 32767)).toBe(0);
    clock(memory, { in: 0x1111, load: 1, address: 30000 });
    expect(read(memory, 30000)).toBe(0);
    // in order of happening: read 24577, read 32767, the write at 30000 (found when the clock ticks), read 30000
    const found = memory.diagnostics();
    expect(found.map((d) => d.severity)).toEqual(["warning", "warning", "error", "warning"]);
    expect(found[0].message).toBe("Memory read at address 24577: nothing is mapped there (RAM 0..16383, screen 16384..24575, keyboard 24576). The output is 0.");
    expect(found[0].hint).toMatch(/Harmless if the CPU does not use M/);
    expect(found[2].message).toBe("Memory write to address 30000 ignored: nothing is mapped there (RAM 0..16383, screen 16384..24575, keyboard 24576).");
    expect(found[2].hint).toBe("Check the address pin: valid addresses are 0 to 24576.");
    expect(found[3].message).toMatch(/^Memory read at address 30000:/);
    // nothing else changed
    for (const address of [0, 1, 16383, 16384, 24575, 24576]) expect(read(memory, address), `word ${address}`).toBe(0);
  });

  it("load = 0 writes nothing, however the other pins change", () => {
    const memory = fresh();
    clock(memory, { in: 55, load: 0, address: 9 });
    expect(read(memory, 9)).toBe(0);
    clock(memory, { in: 55, load: 1, address: 9 });
    clock(memory, { in: 66, load: 0, address: 9 });
    expect(read(memory, 9)).toBe(55);
  });

  it("what the tick sampled is what the tock stores, and a tock without a tick stores nothing", () => {
    const memory = fresh();
    memory.tick?.({ in: 5, load: 1, address: 20 });
    memory.eval({ address: 21, in: 99, load: 0 });
    memory.tock?.();
    expect(read(memory, 20)).toBe(5);
    expect(read(memory, 21)).toBe(0);
    memory.tock?.();
    clock(memory, { in: 6, load: 0, address: 20 });
    expect(read(memory, 20)).toBe(5);
  });

  it("eval answers from the address alone and never changes state", () => {
    const memory = fresh();
    clock(memory, { in: 321, load: 1, address: 40 });
    const a = memory.eval({ address: 40, in: 1, load: 1 });
    const b = memory.eval({ address: 40, in: 2, load: 0 });
    const c = memory.eval({ address: 40 });
    expect([a.out, b.out, c.out]).toEqual([321, 321, 321]);
    memory.eval({ address: 41, in: 1, load: 1 });
    expect(read(memory, 41)).toBe(0);
  });

  it("a 16-bit pin value keeps all 16 bits; the address pin is 15 bits", () => {
    const memory = fresh();
    clock(memory, { in: 0xffff, load: 1, address: 5 });
    expect(read(memory, 5)).toBe(0xffff);
    expect(read(memory, 5 + 32768)).toBe(0xffff); // bit 15 of an address pin does not exist
  });

  it("diagnostics are not repeated, stop at 16, and clearDiagnostics starts again", () => {
    const memory = fresh();
    for (let i = 0; i < 5; i++) read(memory, 25000);
    expect(memory.diagnostics()).toHaveLength(1);
    for (let address = 25001; address < 25030; address++) read(memory, address);
    expect(memory.diagnostics()).toHaveLength(16);
    memory.clearDiagnostics();
    expect(memory.diagnostics()).toEqual([]);
    read(memory, 25000);
    expect(memory.diagnostics()).toHaveLength(1);
  });

  it("the report hook of the HDL machine receives each new problem once, with its hint", () => {
    const memory = fresh();
    const notes: string[] = [];
    memory.report = (message) => notes.push(message);
    for (let i = 0; i < 4; i++) read(memory, 31000);
    clock(memory, { in: 1, load: 1, address: 31000 });
    clock(memory, { in: 1, load: 1, address: 31000 });
    expect(notes).toHaveLength(2);
    expect(notes[0]).toMatch(/^Memory read at address 31000: nothing is mapped there/);
    expect(notes[0]).toMatch(/Harmless if the CPU does not use M in this cycle/);
    expect(notes[1]).toMatch(/^Memory write to address 31000 ignored/);
    expect(notes[1]).toMatch(/valid addresses are 0 to 24576\.$/);
  });

  it("peek, poke and the pixel view work outside the clock, for preparing a test", () => {
    const memory = fresh();
    expect(memory.poke(100, 0xbeef)).toBe(true);
    expect(memory.peek(100)).toBe(0xbeef);
    expect(memory.poke(100, -1)).toBe(true); // a negative number is stored as its two's complement
    expect(memory.peek(100)).toBe(0xffff);
    expect(memory.poke(24576, 5)).toBe(false); // the keyboard is not written by poke
    expect(memory.poke(30000, 5)).toBe(false);
    expect(memory.poke(5, 70000)).toBe(false);
    expect(memory.peek(30000)).toBe(0);
    expect(memory.peek(5)).toBe(0);
    expect(memory.diagnostics()).toEqual([]); // preparing a test reports nothing
    expect(memory.poke(SCREEN_BASE, 1)).toBe(true);
    expect(memory.screenPixels()[0]).toBe(1);
  });

  it("reset clears RAM, screen and keyboard", () => {
    const memory = fresh();
    clock(memory, { in: 9, load: 1, address: 3 });
    clock(memory, { in: 9, load: 1, address: SCREEN_BASE });
    memory.pressKey(66);
    memory.reset?.();
    for (const address of [3, SCREEN_BASE, KEYBOARD_ADDRESS]) expect(read(memory, address), `word ${address}`).toBe(0);
  });
});

// ---- CPU: hand-written instruction sequences -------------------------------------------------------------

describe("CPU chip driven by hand", () => {
  const fresh = (): CpuInstance => CPU_CHIP.create() as CpuInstance;
  const regs = (cpu: CpuInstance): { a: number; d: number; pc: number } => ({ a: cpu.a, d: cpu.d, pc: cpu.pc });

  it("computes 2 + 3 and asks to store 5 at address 0 (six instructions, all pins checked by hand)", () => {
    const cpu = fresh();
    // [instruction, inM] -> expected pins before the edge, then registers after the cycle
    const steps: Array<{ word: number; pins: Pins; after: { a: number; d: number; pc: number } }> = [
      { word: AT_2, pins: { outM: 0, writeM: 0, addressM: 0, pc: 0 }, after: { a: 2, d: 0, pc: 1 } },
      { word: D_EQ_A, pins: { outM: 2, writeM: 0, addressM: 2, pc: 1 }, after: { a: 2, d: 2, pc: 2 } },
      { word: AT_3, pins: { outM: 0, writeM: 0, addressM: 2, pc: 2 }, after: { a: 3, d: 2, pc: 3 } },
      { word: D_EQ_D_PLUS_A, pins: { outM: 5, writeM: 0, addressM: 3, pc: 3 }, after: { a: 3, d: 5, pc: 4 } },
      { word: AT_0, pins: { outM: 0, writeM: 0, addressM: 3, pc: 4 }, after: { a: 0, d: 5, pc: 5 } },
      { word: M_EQ_D, pins: { outM: 5, writeM: 1, addressM: 0, pc: 5 }, after: { a: 0, d: 5, pc: 6 } },
    ];
    steps.forEach((step, index) => {
      const inputs = { instruction: step.word, inM: 0, reset: 0 };
      expect(cpu.eval(inputs), `instruction ${index} pins`).toEqual(step.pins);
      cpu.tick(inputs);
      expect(regs(cpu), `instruction ${index} after the tick: nothing has changed yet`).toEqual(index === 0 ? { a: 0, d: 0, pc: 0 } : steps[index - 1].after);
      cpu.tock();
      expect(regs(cpu), `instruction ${index} after the tock`).toEqual(step.after);
    });
  });

  it("between tick and tock the pins still show the old registers, even if the inputs change", () => {
    const cpu = fresh();
    clock(cpu, { instruction: AT_5, inM: 0, reset: 0 }); // A = 5, pc = 1
    cpu.tick({ instruction: D_EQ_A, inM: 0, reset: 0 }); //  samples D=A
    expect(cpu.eval({ instruction: AT_7, inM: 0, reset: 0 })).toMatchObject({ addressM: 5, pc: 1 }); // still the old A and pc
    cpu.tock(); //                                            commits what the tick sampled: D = 5, not a new instruction
    expect(regs(cpu)).toEqual({ a: 5, d: 5, pc: 2 });
  });

  it("a tock without a tick changes nothing", () => {
    const cpu = fresh();
    clock(cpu, { instruction: AT_7, inM: 0, reset: 0 });
    cpu.tock();
    cpu.tock();
    expect(regs(cpu)).toEqual({ a: 7, d: 0, pc: 1 });
  });

  it("AM=M-1 stores at the OLD A, then A takes the new value (inM = 7 at address 10)", () => {
    const cpu = fresh();
    clock(cpu, { instruction: AT_10, inM: 0, reset: 0 }); // A = 10
    const inputs = { instruction: AM_EQ_M_MINUS_1, inM: 7, reset: 0 };
    expect(cpu.eval(inputs)).toEqual({ outM: 6, writeM: 1, addressM: 10, pc: 1 });
    clock(cpu, inputs);
    expect(regs(cpu)).toEqual({ a: 6, d: 0, pc: 2 });
    expect(cpu.eval({ instruction: 0, inM: 0, reset: 0 }).addressM).toBe(6); // the next instruction addresses 6
  });

  it("D=M reads inM and writes nothing; M=-1 asks to store 0xFFFF", () => {
    const cpu = fresh();
    expect(cpu.eval({ instruction: D_EQ_M, inM: 0x1234, reset: 0 })).toMatchObject({ outM: 0x1234, writeM: 0 });
    clock(cpu, { instruction: D_EQ_M, inM: 0x1234, reset: 0 });
    expect(cpu.d).toBe(0x1234);
    expect(cpu.eval({ instruction: M_EQ_MINUS_1, inM: 0, reset: 0 })).toMatchObject({ outM: 0xffff, writeM: 1 });
  });

  it("jumps go to the A from BEFORE the instruction: D;JLT, D;JGT and A=A+1;JMP", () => {
    const cpu = fresh();
    clock(cpu, { instruction: D_EQ_MINUS_1, inM: 0, reset: 0 }); // D = 0xFFFF = -1, pc = 1
    clock(cpu, { instruction: AT_100, inM: 0, reset: 0 }); //       A = 100, pc = 2
    clock(cpu, { instruction: D_JGT, inM: 0, reset: 0 }); //        D is negative: no jump
    expect(regs(cpu)).toEqual({ a: 100, d: 0xffff, pc: 3 });
    clock(cpu, { instruction: D_JLT, inM: 0, reset: 0 }); //        D < 0: jump to A
    expect(regs(cpu)).toEqual({ a: 100, d: 0xffff, pc: 100 });
    clock(cpu, { instruction: D_JLE, inM: 0, reset: 0 }); //        D <= 0: jump again
    expect(cpu.pc).toBe(100);
    clock(cpu, { instruction: AT_5, inM: 0, reset: 0 }); //         A = 5, pc = 101
    clock(cpu, { instruction: A_PLUS_1_JMP_A, inM: 0, reset: 0 }); // A becomes 6, but the jump target is the OLD A = 5
    expect(regs(cpu)).toEqual({ a: 6, d: 0xffff, pc: 5 });
  });

  it("reset = 1 sends the pc to 0 at the tock, while the instruction itself still executes", () => {
    const cpu = fresh();
    clock(cpu, { instruction: AT_5, inM: 0, reset: 0 });
    clock(cpu, { instruction: AT_5, inM: 0, reset: 0 });
    expect(cpu.pc).toBe(2);
    clock(cpu, { instruction: D_EQ_A, inM: 0, reset: 1 }); // D = 5 AND pc = 0
    expect(regs(cpu)).toEqual({ a: 5, d: 5, pc: 0 });
    clock(cpu, { instruction: JMP, inM: 0, reset: 1 }); //     a jump is overridden by the reset
    expect(cpu.pc).toBe(0);
    clock(cpu, { instruction: AT_7, inM: 0, reset: 1 }); //    so is the plain advance of an A-instruction
    expect(regs(cpu)).toEqual({ a: 7, d: 5, pc: 0 });
  });

  it("reset() is the power-on state: A, D and pc are 0 and nothing is pending", () => {
    const cpu = fresh();
    clock(cpu, { instruction: AT_5, inM: 0, reset: 0 });
    cpu.tick({ instruction: D_EQ_A, inM: 0, reset: 0 });
    cpu.reset?.();
    cpu.tock(); // the pending step was forgotten
    expect(regs(cpu)).toEqual({ a: 0, d: 0, pc: 0 });
  });

  it("addressM and pc read nothing; outM and writeM follow the instruction and inM", () => {
    const cpu = fresh();
    clock(cpu, { instruction: AT_100, inM: 0, reset: 0 });
    const one = cpu.eval({ instruction: M_EQ_D, inM: 0, reset: 0 });
    const two = cpu.eval({ instruction: D_EQ_M, inM: 0x4242, reset: 1 });
    expect([one.addressM, one.pc]).toEqual([100, 1]);
    expect([two.addressM, two.pc]).toEqual([100, 1]); // not affected by instruction, inM or reset
    expect([one.writeM, two.writeM]).toEqual([1, 0]);
    expect(two.outM).toBe(0x4242);
    expect(cpu.eval({}).addressM).toBe(100); // an eval of just the register outputs needs no input at all
  });

  it("eval never changes the registers", () => {
    const cpu = fresh();
    clock(cpu, { instruction: AT_7, inM: 0, reset: 0 });
    for (let i = 0; i < 5; i++) cpu.eval({ instruction: AM_EQ_M_MINUS_1, inM: 3, reset: 1 });
    expect(regs(cpu)).toEqual({ a: 7, d: 0, pc: 1 });
  });

  it("agrees with the specification's reference interpreter on 600 random instructions from random states", () => {
    const rng = createRng(0xc0ffee);
    const valid = allSpecCInstructions();
    const cpu = fresh();
    for (let i = 0; i < 600; i++) {
      const word = rng.bool() ? valid[rng.int(0, valid.length - 1)].word : rng.int(0, 0x7fff);
      const state = { a: rng.word(), d: rng.word(), pc: rng.int(0, 32767) };
      const inM = rng.word();
      const reset = rng.int(0, 4) === 0;
      cpu.a = state.a;
      cpu.d = state.d;
      cpu.pc = state.pc;
      const want = refStep(state, word, () => inM, reset);
      const pins = cpu.eval({ instruction: word, inM, reset: reset ? 1 : 0 });
      expect(pins.addressM, `word ${word.toString(16)} addressM`).toBe(state.a % 32768);
      expect(pins.pc, `word ${word.toString(16)} pc pin`).toBe(state.pc);
      expect(pins.writeM, `word ${word.toString(16)} writeM`).toBe(want.write === undefined ? 0 : 1);
      if (want.write !== undefined) {
        expect(pins.outM, `word ${word.toString(16)} outM`).toBe(want.write.value);
        expect(want.write.address, `word ${word.toString(16)} write address`).toBe(pins.addressM);
      } else if (want.out !== undefined) {
        expect(pins.outM, `word ${word.toString(16)} outM`).toBe(want.out);
      }
      clock(cpu, { instruction: word, inM, reset: reset ? 1 : 0 });
      expect(regs(cpu), `word ${word.toString(16)} after the cycle from ${JSON.stringify(state)}`).toEqual(want.next);
    }
  });
});

// ---- Computer: CPU + ROM32K + Memory ---------------------------------------------------------------------

describe("Computer chip driven by hand", () => {
  const fresh = (): ComputerInstance => COMPUTER_CHIP.create() as ComputerInstance;
  const cycle = (computer: ComputerInstance, reset = 0): void => clock(computer, { reset });

  it("runs 2 + 3 -> RAM[0] in six cycles; registers and memory change at the tock", () => {
    const computer = fresh();
    computer.loadProgram([AT_2, D_EQ_A, AT_3, D_EQ_D_PLUS_A, AT_0, M_EQ_D]);
    for (let i = 0; i < 5; i++) cycle(computer);
    expect(computer.registers()).toEqual({ a: 0, d: 5, pc: 5 });
    expect(computer.ramWord(0)).toBe(0); // M=D has not run yet
    computer.tick({ reset: 0 }); //      M=D is sampled ...
    expect(computer.ramWord(0)).toBe(0); // ... but nothing is visible before the falling edge
    expect(computer.registers().pc).toBe(5);
    computer.tock();
    expect(computer.ramWord(0)).toBe(5);
    expect(computer.registers()).toEqual({ a: 0, d: 5, pc: 6 });
    expect(computer.cycle).toBe(6);
  });

  it("has no output pins and no combinational behaviour", () => {
    expect(fresh().eval()).toEqual({});
  });

  it("a tock without a tick is not a cycle", () => {
    const computer = fresh();
    computer.loadProgram([AT_7]);
    computer.tock();
    expect(computer.cycle).toBe(0);
    cycle(computer);
    computer.tock();
    expect(computer.cycle).toBe(1);
    expect(computer.registers()).toEqual({ a: 7, d: 0, pc: 1 });
  });

  it("reset = 1 sends the pc back to 0 and keeps RAM; reset() clears registers and RAM but keeps the program", () => {
    const computer = fresh();
    computer.loadProgram([AT_5, D_EQ_A, AT_0, M_EQ_D, AT_2]);
    for (let i = 0; i < 4; i++) cycle(computer);
    expect(computer.ramWord(0)).toBe(5);
    cycle(computer, 1); // executes `@2` and then starts again at 0
    expect(computer.registers()).toEqual({ a: 2, d: 5, pc: 0 });
    expect(computer.ramWord(0)).toBe(5);
    computer.reset();
    expect(computer.registers()).toEqual({ a: 0, d: 0, pc: 0 });
    expect(computer.ramWord(0)).toBe(0);
    expect(computer.cycle).toBe(0);
    cycle(computer);
    expect(computer.registers().a).toBe(5); // the program survived the reset
  });

  it("the keyboard is readable through @KBD (24576 = 0x6000): D=M copies the key into RAM[1]", () => {
    const computer = fresh();
    // @24576, D=M, @1, M=D
    computer.loadProgram([0x6000, D_EQ_M, 0x0001, M_EQ_D]);
    computer.pressKey(75);
    for (let i = 0; i < 4; i++) cycle(computer);
    expect(computer.ramWord(1)).toBe(75);
    computer.releaseKey();
    expect(computer.ramWord(KEYBOARD_ADDRESS)).toBe(0);
  });

  it("the screen is at 16384 (0x4000): M=-1 there blackens the 16 leftmost pixels, and nothing else", () => {
    const computer = fresh();
    computer.loadProgram([0x4000, M_EQ_MINUS_1]);
    cycle(computer);
    cycle(computer);
    expect(computer.ramWord(16384)).toBe(0xffff);
    const pixels = computer.screenPixels();
    expect(Array.from(pixels.subarray(0, 16)).every((p) => p === 1)).toBe(true);
    expect(pixels.reduce((sum, p) => sum + p, 0)).toBe(16);
  });

  it("a read of an unmapped address is reported only when the instruction really uses M", () => {
    const quiet = fresh();
    // @30000 (0x7530), D=A: A holds a constant that is not an address; nothing is read
    quiet.loadProgram([0x7530, D_EQ_A]);
    cycle(quiet);
    cycle(quiet);
    expect(quiet.registers().d).toBe(30000);
    expect(quiet.diagnostics()).toEqual([]);

    const loud = fresh();
    // @30000, D=M: now M = RAM[30000] is read
    loud.loadProgram([0x7530, D_EQ_M]);
    cycle(loud);
    cycle(loud);
    expect(loud.registers().d).toBe(0);
    expect(loud.diagnostics()).toHaveLength(1);
    expect(loud.diagnostics()[0]).toMatchObject({ severity: "warning" });
    expect(loud.diagnostics()[0].message).toMatch(/^Memory read at address 30000: nothing is mapped there/);
    loud.clearDiagnostics();
    expect(loud.diagnostics()).toEqual([]);
  });

  it("an unmapped write is ignored, reported, and the machine carries on", () => {
    const computer = fresh();
    computer.loadProgram([0x7530, M_EQ_MINUS_1, AT_5]); // @30000, M=-1, @5
    for (let i = 0; i < 3; i++) cycle(computer);
    expect(computer.registers()).toEqual({ a: 5, d: 0, pc: 3 });
    expect(computer.diagnostics().map((d) => d.severity)).toEqual(["error"]);
  });

  it("the HDL machine's report hook reaches the memory inside", () => {
    const computer = fresh();
    const notes: string[] = [];
    computer.report = (message) => notes.push(message);
    expect(computer.report).toBeDefined();
    computer.loadProgram([0x7530, D_EQ_M]);
    cycle(computer);
    cycle(computer);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/nothing is mapped there/);
    computer.report = undefined;
    expect(computer.report).toBeUndefined();
  });

  it("setRamWord prepares memory without a clock, and refuses what a program could not write", () => {
    const computer = fresh();
    expect(computer.setRamWord(10, 1234)).toBe(true);
    expect(computer.ramWord(10)).toBe(1234);
    expect(computer.setRamWord(KEYBOARD_ADDRESS, 1)).toBe(false);
    expect(computer.setRamWord(30000, 1)).toBe(false);
    expect(computer.ramWord(30000)).toBe(0);
  });
});

// ---- The Computer chip against HackComputer on small programs --------------------------------------------

/** Index of the first mapped word where the two machines differ, or -1. */
function firstMemoryDifference(chip: ComputerInstance, emulator: HackComputer): number {
  for (let address = 0; address < MEMORY_WORDS; address++) {
    if (chip.ramWord(address) !== emulator.ramWord(address)) return address;
  }
  return -1;
}

function programNamed(programs: readonly TestProgram[], name: string): TestProgram {
  const program = programs.find((f) => f.name === name);
  if (program === undefined) throw new Error(`no program ${name}`);
  return program;
}

/** One test for each halting program: run on both machines, case by case. */
function testsOfSameState(programs: readonly TestProgram[], picked: readonly string[]): void {
  for (const name of picked) {
    it(`${name}: identical registers and memory, and the memory the fixture's oracle expects`, () => {
      const fixture = programNamed(programs, name);
      const words = assemble(fixture.source).words;
      const cases = fixture.family(4242).filter((_, index) => index < 12 || index % 5 === 0);
      expect(cases.length).toBeGreaterThanOrEqual(12);
      for (const c of cases) {
        const emulator = new HackComputer(words);
        const chip = COMPUTER_CHIP.create() as ComputerInstance;
        chip.loadProgram(words);
        for (const [key, value] of Object.entries(c.test.setup.ram ?? {})) {
          emulator.memory.write(Number(key), value);
          chip.setRamWord(Number(key), value);
        }
        const outcome = emulator.run(c.test.run.maxCycles, undefined, { stopWhenHalted: true, endOfProgram: words.length });
        expect(outcome.reason, `${name} ${c.label}`).toBe("halted");
        for (let i = 0; i < outcome.cycles; i++) clock(chip, { reset: 0 });

        expect(chip.cycle, `${name} ${c.label}`).toBe(emulator.cycle);
        expect(chip.registers(), `${name} ${c.label}`).toEqual({ a: emulator.a, d: emulator.d, pc: emulator.pc });
        expect(firstMemoryDifference(chip, emulator), `${name} ${c.label}: first word where chip and emulator differ`).toBe(-1);
        for (const [key, value] of Object.entries(c.test.expect.ram ?? {})) {
          expect(chip.ramWord(Number(key)), `${name} ${c.label} RAM[${key}]`).toBe(value & 0xffff);
        }
        expect(chip.diagnostics(), `${name} ${c.label}`).toEqual([]);
        expect(emulator.faultCount, `${name} ${c.label}`).toBe(0);
      }
    });
  }
}

describe("Computer chip against HackComputer: the same made-up programs give the same machine state", () => {
  testsOfSameState(TEST_PROGRAMS, ["common_divisor", "running_totals", "screen_stripe"]);

  it("key_tally: the key goes down and up again while the program runs, and both machines count the same", () => {
    const words = assemble(programNamed(TEST_PROGRAMS, "key_tally").source).words;
    const emulator = new HackComputer(words);
    const chip = COMPUTER_CHIP.create() as ComputerInstance;
    chip.loadProgram(words);
    const run = (cycles: number): void => {
      emulator.run(cycles, undefined, { stopWhenHalted: false });
      for (let i = 0; i < cycles; i++) clock(chip, { reset: 0 });
    };
    run(800);                                      // one pass is 8 cycles: 100 passes without a key
    emulator.pressKey(65); chip.pressKey(65);
    run(400);                                      // 50 passes with the key held
    emulator.pressKey(0); chip.releaseKey();
    run(80);                                       // 10 more without it
    expect([chip.ramWord(11), chip.ramWord(12)]).toEqual([110, 50]);
    expect(emulator.cycle).toBe(1280);
    expect(chip.cycle).toBe(1280);
    expect(firstMemoryDifference(chip, emulator)).toBe(-1);
    expect(chip.registers()).toEqual({ a: emulator.a, d: emulator.d, pc: emulator.pc });
  });
});

describeWithSolutions("Computer chip against HackComputer: the same fixture programs give the same machine state", () => {
  testsOfSameState(ASM_SOLUTIONS, ["add_cells", "max_of_two", "sum_to_n", "multiply_by_adding", "absolute_value", "countdown_fill", "copy_array",
    "count_set_bits", "swap_cells", "min_of_array", "sign_of", "fibonacci"]);

  it("clear_screen: 8192 words cleared through the chips, ~82,000 cycles, same screen as the emulator", () => {
    const fixture = programNamed(ASM_SOLUTIONS, "clear_screen");
    const words = assemble(fixture.source).words;
    const c = fixture.family(1).find((x) => x.label === "black screen is cleared");
    if (c === undefined) throw new Error("no case");
    const emulator = new HackComputer(words);
    const chip = COMPUTER_CHIP.create() as ComputerInstance;
    chip.loadProgram(words);
    for (const [key, value] of Object.entries(c.test.setup.ram ?? {})) {
      emulator.memory.write(Number(key), value);
      chip.setRamWord(Number(key), value);
    }
    expect(chip.screenPixels().reduce((sum, p) => sum + p, 0)).toBe(512 * 256); // it starts all black
    const outcome = emulator.run(c.test.run.maxCycles, undefined, { stopWhenHalted: true, endOfProgram: words.length });
    expect(outcome.reason).toBe("halted");
    for (let i = 0; i < outcome.cycles; i++) clock(chip, { reset: 0 });
    expect(chip.screenPixels().reduce((sum, p) => sum + p, 0)).toBe(0);
    expect(firstMemoryDifference(chip, emulator)).toBe(-1);
    expect(chip.registers()).toEqual({ a: emulator.a, d: emulator.d, pc: emulator.pc });
  });

  it("fill_while_key: with a key held, 40,000 cycles leave the same half-painted screen in both", () => {
    const fixture = programNamed(ASM_SOLUTIONS, "fill_while_key");
    const words = assemble(fixture.source).words;
    const emulator = new HackComputer(words);
    const chip = COMPUTER_CHIP.create() as ComputerInstance;
    chip.loadProgram(words);
    emulator.pressKey(65);
    chip.pressKey(65);
    emulator.run(40_000, undefined, { stopWhenHalted: false });
    for (let i = 0; i < 40_000; i++) clock(chip, { reset: 0 });
    expect(emulator.cycle).toBe(40_000);
    const black = chip.screenPixels().reduce((sum, p) => sum + p, 0);
    expect(black).toBeGreaterThan(0);
    expect(black).toBeLessThan(512 * 256); // 40,000 cycles are well short of a whole pass
    expect(black % 16).toBe(0); // the program only stores whole words
    expect(firstMemoryDifference(chip, emulator)).toBe(-1);
    expect(chip.registers()).toEqual({ a: emulator.a, d: emulator.d, pc: emulator.pc });
  });
});

// ---- Random programs: chips, emulator and the independent reference agree --------------------------------

describe("Computer chip, HackComputer and the reference interpreter agree on random programs", () => {
  const valid = allSpecCInstructions();

  /** A random program of valid instructions whose A values hit RAM, the screen, the keyboard word and unmapped addresses. */
  function randomProgram(seed: number, length: number): number[] {
    const rng = createRng(seed);
    const words: number[] = [];
    for (let i = 0; i < length; i++) {
      if (rng.int(0, 2) === 0) {
        const kind = rng.int(0, 9);
        let value: number;
        if (kind < 5) value = rng.int(0, 40);
        else if (kind < 7) value = SCREEN_BASE + rng.int(0, 8191);
        else if (kind === 7) value = KEYBOARD_ADDRESS;
        else if (kind === 8) value = rng.int(24577, 32767);
        else value = rng.int(0, 32767);
        words.push(value);
      } else {
        words.push(valid[rng.int(0, valid.length - 1)].word);
      }
    }
    return words;
  }

  function oracle(words: number[], cycles: number): { state: { a: number; d: number; pc: number }; ram: Uint16Array } {
    const ram = new Uint16Array(MEMORY_WORDS);
    ram[KEYBOARD_ADDRESS] = 77;
    let state = { a: 0, d: 0, pc: 0 };
    for (let i = 0; i < cycles; i++) {
      const word = state.pc < words.length ? words[state.pc] : 0;
      const outcome = refStep(state, word, (address) => (address < MEMORY_WORDS ? ram[address] : 0));
      if (outcome.write !== undefined && outcome.write.address < KEYBOARD_ADDRESS) ram[outcome.write.address] = outcome.write.value;
      state = outcome.next;
    }
    return { state, ram };
  }

  it("120 random programs of 60 instructions x 400 cycles: registers and all 24577 memory words agree", () => {
    for (let seed = 1; seed <= 120; seed++) {
      const words = randomProgram(seed, 60);
      const cycles = 400;
      const want = oracle(words, cycles);

      const emulator = new HackComputer(words);
      emulator.pressKey(77);
      for (let i = 0; i < cycles; i++) emulator.step();

      const chip = COMPUTER_CHIP.create() as ComputerInstance;
      chip.loadProgram(words);
      chip.pressKey(77);
      for (let i = 0; i < cycles; i++) clock(chip, { reset: 0 });

      const label = `program ${seed}`;
      expect({ a: emulator.a, d: emulator.d, pc: emulator.pc }, `${label} emulator vs reference`).toEqual(want.state);
      expect(chip.registers(), `${label} chip vs reference`).toEqual(want.state);
      let differs = -1;
      for (let address = 0; address < MEMORY_WORDS && differs < 0; address++) {
        if (chip.ramWord(address) !== want.ram[address] || emulator.ramWord(address) !== want.ram[address]) differs = address;
      }
      expect(differs, `${label}: first memory word that is not the reference value`).toBe(-1);
    }
  });

  it("also with words that are not valid instructions: the chip and the emulator still do the same", () => {
    const rng = createRng(2718);
    for (let round = 0; round < 40; round++) {
      const words = Array.from({ length: 50 }, () => (rng.bool() ? rng.word() : valid[rng.int(0, valid.length - 1)].word));
      const emulator = new HackComputer(words);
      const chip = COMPUTER_CHIP.create() as ComputerInstance;
      chip.loadProgram(words);
      for (let i = 0; i < 300; i++) {
        emulator.step();
        clock(chip, { reset: 0 });
      }
      expect(chip.registers(), `round ${round}`).toEqual({ a: emulator.a, d: emulator.d, pc: emulator.pc });
      expect(firstMemoryDifference(chip, emulator), `round ${round}`).toBe(-1);
    }
  });

  it("a reset in the middle of a random run restarts both machines the same way", () => {
    const words = randomProgram(99, 60);
    const emulator = new HackComputer(words);
    const chip = COMPUTER_CHIP.create() as ComputerInstance;
    chip.loadProgram(words);
    for (let i = 0; i < 150; i++) {
      emulator.step();
      clock(chip, { reset: 0 });
    }
    emulator.step(); // the emulator's reset line acts after the instruction, like the chip's reset pin
    clock(chip, { reset: 1 });
    emulator.reset();
    expect(chip.registers()).toEqual({ a: emulator.a, d: emulator.d, pc: 0 });
    for (let i = 0; i < 150; i++) {
      emulator.step();
      clock(chip, { reset: 0 });
    }
    expect(chip.registers()).toEqual({ a: emulator.a, d: emulator.d, pc: emulator.pc });
    expect(firstMemoryDifference(chip, emulator)).toBe(-1);
  });
});

// ---- Speed -----------------------------------------------------------------------------------------------

describe("Computer chip: speed", () => {
  it("runs at least 250,000 cycles per second through tick and tock (the floor; the measured figure is printed)", () => {
    const computer = COMPUTER_CHIP.create() as ComputerInstance;
    computer.loadProgram(assemble("(LOOP)\n@n\nM=M+1\n@LOOP\n0;JMP").words);
    const pins = { reset: 0 };
    for (let i = 0; i < 50_000; i++) clock(computer, pins); // warm-up
    const cycles = 400_000;
    const start = performance.now();
    for (let i = 0; i < cycles; i++) clock(computer, pins);
    const rate = cycles / ((performance.now() - start) / 1000);
    console.info(`Computer chip speed: ${Math.round(rate).toLocaleString("en-US")} cycles/s (${(rate / 1e6).toFixed(2)} M/s) through tick and tock`);
    expect(computer.cycle).toBe(450_000);
    expect(rate).toBeGreaterThan(250_000);
  });
});

// ---- Mutants: deliberately wrong chips are caught --------------------------------------------------------

describe("deliberately wrong chips are caught by hand-written checks", () => {
  type Registers = { a: number; d: number; pc: number };
  type StepFn = (state: CpuState, instruction: number, inM: number, reset: boolean) => CpuStepResult;

  /** A CPU chip built on a replaceable step function, so a wrong step (or a wrong clocking) can be plugged in. */
  class StepCpu implements BuiltinInstance, Registers {
    a = 0;
    d = 0;
    pc = 0;
    private pending: CpuStepResult | undefined;
    constructor(private readonly step: StepFn, private readonly showNextPc = false) {}
    eval(inputs: Pins): Pins {
      const r = this.step(this, inputs.instruction ?? 0, inputs.inM ?? 0, false);
      return { outM: r.outM, writeM: r.writeM ? 1 : 0, addressM: r.addressM, pc: this.showNextPc ? r.pc : this.pc };
    }
    tick(inputs: Pins): void {
      this.pending = this.step(this, inputs.instruction ?? 0, inputs.inM ?? 0, (inputs.reset ?? 0) === 1);
    }
    tock(): void {
      if (this.pending === undefined) return;
      this.a = this.pending.a;
      this.d = this.pending.d;
      this.pc = this.pending.pc;
      this.pending = undefined;
    }
  }

  /** Runs the hand-derived sequences and returns what went wrong (an empty list for a correct CPU). */
  function cpuProblems(cpu: BuiltinInstance & Registers): string[] {
    const problems: string[] = [];
    const want = (what: string, got: unknown, expected: unknown): void => {
      if (JSON.stringify(got) !== JSON.stringify(expected)) problems.push(`${what}: got ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`);
    };
    const run = (instruction: number, inM = 0, reset = 0): void => clock(cpu, { instruction, inM, reset });

    run(AT_2); run(D_EQ_A); run(AT_3); run(D_EQ_D_PLUS_A);
    want("2 + 3", [cpu.a, cpu.d, cpu.pc], [3, 5, 4]);
    run(AT_10); //                                   A = 10, pc = 5
    want("AM=M-1 pins (inM = 7 at address 10)", cpu.eval({ instruction: AM_EQ_M_MINUS_1, inM: 7, reset: 0 }), { outM: 6, writeM: 1, addressM: 10, pc: 5 });
    run(AM_EQ_M_MINUS_1, 7);
    want("AM=M-1 registers", [cpu.a, cpu.d, cpu.pc], [6, 5, 6]);
    run(AT_5); run(A_PLUS_1_JMP_A); //               the jump goes to the OLD A
    want("A=A+1;JMP", [cpu.a, cpu.pc], [6, 5]);
    run(D_EQ_MINUS_1); run(AT_100); //               D = -1, A = 100, pc = 7
    run(D_JGT);
    want("D;JGT with D < 0 does not jump", cpu.pc, 8);
    run(D_JLT);
    want("D;JLT with D < 0 jumps to A", cpu.pc, 100);
    run(AT_0); run(D_EQ_A); run(AT_100); //          D = 0, A = 100, pc = 103
    run(D_JGT);
    want("D;JGT with D = 0 does not jump", cpu.pc, 104);
    run(AT_7); run(D_EQ_A, 0x1234); //               D=A ignores inM
    want("D=A ignores inM", cpu.d, 7);
    run(AT_5); run(D_EQ_A, 0, 1); //                 reset: D=A still happens, pc = 0
    want("reset after D=A", [cpu.d, cpu.pc], [5, 0]);
    run(AT_7, 0, 1);
    want("reset after @7", [cpu.a, cpu.pc], [7, 0]);
    run(AT_7); //                                    pc = 1
    want("@7 advances the pc", cpu.pc, 1);
    cpu.tick?.({ instruction: AT_3, inM: 0, reset: 0 });
    want("pc pin between tick and tock", cpu.eval({ instruction: AT_3, inM: 0, reset: 0 }).pc, 1);
    cpu.tock?.();
    run(0x7fff); run(JMP); //                        jump to 32767 ...
    want("jump to 32767", cpu.pc, 32767);
    run(AT_0); //                                    ... and the pc wraps after the last address
    want("pc wraps at 32768", cpu.pc, 0);
    return problems;
  }

  it("the correct CPU chip passes the sequences (so a failure below means a wrong chip, not a wrong check)", () => {
    expect(cpuProblems(CPU_CHIP.create() as CpuInstance)).toEqual([]);
    expect(cpuProblems(new StepCpu(cpuStep))).toEqual([]);
  });

  const wrongSteps: Array<[string, StepFn]> = [
    ["takes the jump target from the NEW A", (s, w, m, r) => {
      const res = cpuStep(s, w, m, r);
      return res.jumped ? { ...res, pc: res.a & 0x7fff } : res;
    }],
    ["puts the memory address of a write at the NEW A", (s, w, m, r) => {
      const res = cpuStep(s, w, m, r);
      return res.writeM ? { ...res, addressM: res.a & 0x7fff } : res;
    }],
    ["never jumps", (s, w, m, r) => {
      const res = cpuStep(s, w, m, r);
      return res.jumped ? { ...res, jumped: false, pc: (s.pc + 1) & 0x7fff } : res;
    }],
    ["treats JGT as true for zero as well", (s, w, m, r) => {
      const res = cpuStep(s, w, m, r);
      return (w & 0x8000) !== 0 && (w & 7) === 1 && res.zr === 1 && !r ? { ...res, jumped: true, pc: s.a & 0x7fff } : res;
    }],
    ["ignores reset", (s, w, m) => cpuStep(s, w, m, false)],
    ["lets reset undo the instruction's own effects", (s, w, m, r) => {
      const res = cpuStep(s, w, m, r);
      return r ? { ...res, a: s.a, d: s.d } : res;
    }],
    ["does not advance the pc after an A-instruction", (s, w, m, r) => {
      const res = cpuStep(s, w, m, r);
      return (w & 0x8000) === 0 && !r ? { ...res, pc: s.pc & 0x7fff } : res;
    }],
    ["reads inM even when the a bit is 0", (s, w, m, r) => cpuStep(s, w | 0x1000, m, r)],
    ["reads A where it should read M", (s, w, m, r) => cpuStep(s, w & 0xefff, m, r)],
    ["lets the pc grow past 15 bits", (s, w, m, r) => {
      const res = cpuStep(s, w, m, r);
      return !res.jumped && !r ? { ...res, pc: s.pc + 1 } : res;
    }],
    ["does not write D when the D destination bit is set", (s, w, m, r) => {
      const res = cpuStep(s, w, m, r);
      return (w & 0x8000) !== 0 ? { ...res, d: s.d } : res;
    }],
  ];
  for (const [name, step] of wrongSteps) {
    it(`a CPU that ${name} is caught`, () => {
      expect(cpuProblems(new StepCpu(step)).length).toBeGreaterThan(0);
    });
  }

  it("a CPU whose pc pin shows the NEXT pc before the tock (as if it were combinational) is caught", () => {
    const problems = cpuProblems(new StepCpu(cpuStep, true));
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join(" ")).toMatch(/pc pin between tick and tock/);
  });

  /** A Memory with a wrong rule plugged in around the real one. */
  class WrongMemory implements BuiltinInstance {
    private readonly inner = MEMORY_CHIP.create() as MemoryInstance;
    constructor(private readonly options: { eager?: boolean; address?: (address: number) => number }) {}
    private map(inputs: Pins): Pins {
      return this.options.address === undefined ? inputs : { ...inputs, address: this.options.address(inputs.address ?? 0) };
    }
    eval(inputs: Pins): Pins { return this.inner.eval(this.map(inputs)); }
    tick(inputs: Pins): void {
      this.inner.tick(this.map(inputs));
      if (this.options.eager) this.inner.tock();
    }
    tock(): void { this.inner.tock(); }
    pressKey(code: number): void { this.inner.pressKey(code); }
  }

  /** Hand-derived checks of the memory map and the clocking; an empty list for a correct Memory. */
  function memoryProblems(memory: BuiltinInstance & { pressKey(code: number): void }): string[] {
    const problems: string[] = [];
    const want = (what: string, got: unknown, expected: unknown): void => {
      if (got !== expected) problems.push(`${what}: got ${String(got)}, expected ${String(expected)}`);
    };
    const read = (address: number): number => memory.eval({ address }).out;
    memory.tick?.({ in: 0x1111, load: 1, address: 0 });
    want("old value until the tock", read(0), 0);
    memory.tock?.();
    want("new value after the tock", read(0), 0x1111);
    clock(memory, { in: 0x2222, load: 1, address: 16384 });
    want("RAM[0] and the first screen word are different words", read(0), 0x1111);
    want("first screen word", read(16384), 0x2222);
    clock(memory, { in: 0x3333, load: 1, address: 16383 });
    want("last RAM word", read(16383), 0x3333);
    want("first screen word is not the last RAM word", read(16384), 0x2222);
    memory.pressKey(65);
    want("keyboard", read(24576), 65);
    clock(memory, { in: 1, load: 1, address: 24576 });
    want("the keyboard cannot be written", read(24576), 65);
    want("an unmapped address reads 0", read(24577), 0);
    want("the last address on the bus reads 0", read(32767), 0);
    clock(memory, { in: 9, load: 0, address: 5 });
    want("load = 0 writes nothing", read(5), 0);
    return problems;
  }

  it("the correct Memory passes the checks, and each wrong rule is caught", () => {
    expect(memoryProblems(MEMORY_CHIP.create() as MemoryInstance)).toEqual([]);
    const wrong: Array<[string, WrongMemory]> = [
      ["writes at the tick instead of the tock", new WrongMemory({ eager: true })],
      ["lets the screen alias RAM (address & 0x3fff)", new WrongMemory({ address: (a) => a & 0x3fff })],
      ["treats every address above the screen as the keyboard", new WrongMemory({ address: (a) => Math.min(a, 24576) })],
      ["wraps addresses at 16 K words", new WrongMemory({ address: (a) => a % 16384 })],
    ];
    for (const [name, memory] of wrong) {
      expect(memoryProblems(memory).length, `a Memory that ${name}`).toBeGreaterThan(0);
    }
  });
});
