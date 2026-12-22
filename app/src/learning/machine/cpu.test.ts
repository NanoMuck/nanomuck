import { describe, expect, it } from "vitest";
import { assemble } from "./assembler";
import {
  HackComputer, HALT_JUMP_WORD, isHaltedState, TRACE_CAPACITY, type TraceEntry,
} from "./cpu";
import { disassemble } from "./isa";
import { createRng } from "./prng";
import { allSpecCInstructions, refDecode, refStep, type RefState } from "./testSupport";

function W(text: string): number {
  return parseInt(text.replace(/ /g, ""), 2);
}

function load(source: string): HackComputer {
  const result = assemble(source);
  if (!result.ok) throw new Error(`test program does not assemble: ${JSON.stringify(result.diagnostics)}`);
  return new HackComputer(result.words);
}

/** @2, D=A, @3, D=D+A, @0, M=D, then the end loop: RAM[0] = 2 + 3, written as raw binary on purpose. */
const ADD_PROGRAM = [
  W("0000000000000010"), // 0: @2
  W("1110110000010000"), // 1: D=A
  W("0000000000000011"), // 2: @3
  W("1110000010010000"), // 3: D=D+A
  W("0000000000000000"), // 4: @0
  W("1110001100001000"), // 5: M=D
  W("0000000000000110"), // 6: @6
  W("1110101010000111"), // 7: 0;JMP
];

describe("HackComputer: stepping a hand-assembled program", () => {
  it("records every field of every trace entry", () => {
    const computer = new HackComputer(ADD_PROGRAM);
    const entries: TraceEntry[] = [];
    for (let i = 0; i < 8; i++) entries.push(computer.step());
    expect(entries[0]).toEqual({ cycle: 0, pc: 0, word: 2, text: "@2", aBefore: 0, aAfter: 2, dBefore: 0, dAfter: 0, jumped: false, pcAfter: 1 });
    expect(entries[1]).toEqual({ cycle: 1, pc: 1, word: ADD_PROGRAM[1], text: "D=A", aBefore: 2, aAfter: 2, dBefore: 0, dAfter: 2, jumped: false, pcAfter: 2, out: 2 });
    expect(entries[2]).toMatchObject({ cycle: 2, pc: 2, text: "@3", aBefore: 2, aAfter: 3, dBefore: 2, dAfter: 2 });
    expect(entries[3]).toMatchObject({ cycle: 3, pc: 3, text: "D=D+A", aBefore: 3, aAfter: 3, dBefore: 2, dAfter: 5, out: 5, pcAfter: 4 });
    expect(entries[4]).toMatchObject({ cycle: 4, pc: 4, text: "@0", aBefore: 3, aAfter: 0 });
    expect(entries[5]).toEqual({
      cycle: 5, pc: 5, word: ADD_PROGRAM[5], text: "M=D", aBefore: 0, aAfter: 0, dBefore: 5, dAfter: 5, jumped: false, pcAfter: 6,
      out: 5, write: { address: 0, before: 0, after: 5 },
    });
    expect(entries[6]).toMatchObject({ pc: 6, text: "@6", aAfter: 6, pcAfter: 7 });
    expect(entries[7]).toEqual({
      cycle: 7, pc: 7, word: HALT_JUMP_WORD, text: "0;JMP", aBefore: 6, aAfter: 6, dBefore: 5, dAfter: 5, jumped: true, pcAfter: 6, out: 0,
    });
    expect(computer.ram[0]).toBe(5);
    expect(computer.cycle).toBe(8);
  });

  it("a trace entry has `write` when a word was stored (even the same value) and omits it otherwise", () => {
    const computer = load("@7\nM=0");
    computer.step();
    const entry = computer.step();
    expect(entry.write).toEqual({ address: 7, before: 0, after: 0 }); // the write happened, with the same value
    const second = new HackComputer(ADD_PROGRAM);
    expect(second.step().write).toBeUndefined();
    expect("write" in second.step()).toBe(false);
  });

  it("records the value of M for a computation that uses it, and the ALU output for a jump that stores nothing", () => {
    const computer = load("@5\nD=M\n@9\nD-M;JGT");
    computer.ram[5] = 40;
    computer.ram[9] = 3;
    computer.step();
    const load5 = computer.step();
    expect(load5).toMatchObject({ text: "D=M", inM: 40, out: 40, dAfter: 40 });
    computer.step();
    const jump = computer.step();
    expect(jump).toMatchObject({ text: "D-M;JGT", inM: 3, out: 37, jumped: true, pcAfter: 9 });
    expect(jump.write).toBeUndefined();
  });

  it("an A-instruction entry has neither inM nor out", () => {
    const entry = new HackComputer(ADD_PROGRAM).step();
    expect("inM" in entry).toBe(false);
    expect("out" in entry).toBe(false);
  });

  it("an unloaded ROM executes as @0 forever, advancing the pc", () => {
    const computer = new HackComputer();
    for (let i = 0; i < 3; i++) {
      const entry = computer.step();
      expect([entry.pc, entry.text, entry.word, entry.aAfter, entry.pcAfter]).toEqual([i, "@0", 0, 0, i + 1]);
    }
  });

  it("AM=M-1 stores at the OLD A and then A takes the new value", () => {
    const computer = load("@100\nAM=M-1");
    computer.ram[100] = 50;
    computer.step();
    const entry = computer.step();
    expect(entry.write).toEqual({ address: 100, before: 50, after: 49 });
    expect(computer.a).toBe(49);
    expect(computer.ram[100]).toBe(49);
    expect(computer.ram[49]).toBe(0);
  });

  it("a jump takes the A from before the instruction: A=A+1;JMP at pc 1 with A=5 goes to 5", () => {
    const computer = load("@5\nA=A+1;JMP");
    computer.step();
    const entry = computer.step();
    expect(entry).toMatchObject({ jumped: true, pcAfter: 5, aAfter: 6 });
    expect(computer.pc).toBe(5);
  });

  it("D=D+M wraps around at 16 bits", () => {
    const computer = load("@3\nD=-1\nD=D+M");
    computer.ram[3] = 2;
    computer.step(); computer.step();
    const entry = computer.step();
    expect(entry).toMatchObject({ dBefore: 0xffff, dAfter: 1, out: 1 });
  });
});

describe("HackComputer: run and the halted state", () => {
  it("run() stops at the end-of-program loop and reports why", () => {
    const computer = new HackComputer(ADD_PROGRAM);
    expect(computer.halted).toBe(false);
    const result = computer.run(1000);
    expect(result).toEqual({ cycles: 6, reason: "halted" });
    expect(computer.pc).toBe(6);
    expect(computer.halted).toBe(true);
    expect(computer.ram[0]).toBe(5);
    expect(computer.run(1000)).toEqual({ cycles: 0, reason: "halted" });
  });

  it("is also halted in the middle of the loop, at the jump with A = END", () => {
    const computer = new HackComputer(ADD_PROGRAM);
    computer.run(1000);
    computer.step(); // @6
    expect(computer.pc).toBe(7);
    expect(computer.halted).toBe(true);
    computer.step(); // 0;JMP
    expect(computer.pc).toBe(6);
    expect(computer.halted).toBe(true);
  });

  it("a jump to itself is halted: @1 then 0;JMP at address 1", () => {
    const computer = new HackComputer([1, HALT_JUMP_WORD]);
    expect(computer.halted).toBe(false);
    computer.step();
    expect(computer.halted).toBe(true);
    expect(computer.run(10)).toEqual({ cycles: 0, reason: "halted" });
  });

  it("any computation counts when the jump is unconditional and nothing is stored: @0 then D;JMP", () => {
    const computer = new HackComputer([0, W("111 0 001100 000 111")]); // @0, D;JMP
    expect(computer.halted).toBe(true); // at the @0 whose successor is a pure jump
    computer.step();
    expect(computer.pc).toBe(1);
    expect(computer.a).toBe(0);
    expect(computer.halted).toBe(true); // at the jump, A = 0 = the address of the @0 before it
    computer.step(); // jumps back to 0
    expect(computer.pc).toBe(0);
    expect(computer.halted).toBe(true);
    expect(computer.run(10)).toEqual({ cycles: 0, reason: "halted" });
  });

  it("is NOT halted for a conditional jump, a jump that stores something, or a loop that writes memory", () => {
    const conditional = new HackComputer([0, W("111 0 001100 000 010")]); // @0, D;JEQ
    expect(conditional.run(50, undefined, { stopWhenHalted: true })).toEqual({ cycles: 50, reason: "maxCycles" });
    const storing = new HackComputer([0, W("111 0 101010 010 111")]); // @0, D=0;JMP
    expect(storing.run(50)).toEqual({ cycles: 50, reason: "maxCycles" });
    expect(storing.halted).toBe(false);
    const counting = load("(LOOP)\n@n\nM=M+1\n@LOOP\n0;JMP");
    expect(counting.run(100)).toEqual({ cycles: 100, reason: "maxCycles" });
    expect(counting.halted).toBe(false);
  });

  it("isHaltedState: the exact conditions", () => {
    const rom = new Uint16Array(32768);
    rom[5] = 5; rom[6] = HALT_JUMP_WORD; // (END) at 5
    expect(isHaltedState(rom, 5, 123)).toBe(true); // at @END, whatever A holds
    expect(isHaltedState(rom, 6, 5)).toBe(true); // at the jump, A = END
    expect(isHaltedState(rom, 6, 4)).toBe(false); // A elsewhere: jumps away
    expect(isHaltedState(rom, 6, 0x8005)).toBe(true); // only the low 15 bits of A matter
    rom[10] = 7; rom[11] = HALT_JUMP_WORD; // @7 then 0;JMP: not an idiom, @7 is not @10
    expect(isHaltedState(rom, 10, 0)).toBe(false);
    rom[20] = HALT_JUMP_WORD;
    expect(isHaltedState(rom, 20, 20)).toBe(true); // self jump
    expect(isHaltedState(rom, 20, 19)).toBe(false); // rom[19] is not @19
    rom[32767] = 32767; rom[0] = HALT_JUMP_WORD; // the idiom wrapping around the end of ROM
    expect(isHaltedState(rom, 32767, 0)).toBe(true);
    rom[30] = W("111 0 101010 010 111"); // D=0;JMP has a destination
    expect(isHaltedState(rom, 30, 30)).toBe(false);
    rom[40] = W("111 0 001100 000 101"); // D;JNE
    expect(isHaltedState(rom, 40, 40)).toBe(false);
  });

  it("run(maxCycles) returns exactly maxCycles when nothing else stops it", () => {
    const computer = new HackComputer(ADD_PROGRAM);
    expect(computer.run(3)).toEqual({ cycles: 3, reason: "maxCycles" });
    expect(computer.cycle).toBe(3);
    expect(computer.run(0)).toEqual({ cycles: 0, reason: "maxCycles" });
  });

  it("stopWhenHalted: false keeps running in the end loop", () => {
    const computer = new HackComputer(ADD_PROGRAM);
    expect(computer.run(100, undefined, { stopWhenHalted: false })).toEqual({ cycles: 100, reason: "maxCycles" });
  });

  it("rejects a maxCycles that is not a whole number of 0 or more", () => {
    const computer = new HackComputer(ADD_PROGRAM);
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => computer.run(bad), String(bad)).toThrow(RangeError);
  });

  it("stopAtPc stops after the step that lands on that address, before executing it", () => {
    const computer = new HackComputer(ADD_PROGRAM);
    expect(computer.run(100, undefined, { stopAtPc: 4 })).toEqual({ cycles: 4, reason: "stopAtPc" });
    expect(computer.pc).toBe(4);
    expect(computer.cycle).toBe(4);
    expect(computer.ram[0]).toBe(0); // @0 and M=D have not run yet
    // continuing from the stop address executes at least once
    expect(computer.run(100, undefined, { stopAtPc: 4 }).reason).toBe("halted");
  });

  it("until(computer) is checked after every instruction", () => {
    const computer = new HackComputer(ADD_PROGRAM);
    const seen: number[] = [];
    const result = computer.run(100, (c) => { seen.push(c.cycle); return c.ram[0] === 5; });
    expect(result).toEqual({ cycles: 6, reason: "until" });
    expect(seen).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("endOfProgram stops when the pc reaches or passes that address, also when the run starts there", () => {
    const computer = load("@2\nD=A");
    expect(computer.run(100, undefined, { endOfProgram: 2 })).toEqual({ cycles: 2, reason: "endOfProgram" });
    expect(computer.run(100, undefined, { endOfProgram: 2 })).toEqual({ cycles: 0, reason: "endOfProgram" });
    expect(computer.cycle).toBe(2);
  });
});

describe("HackComputer: breakpoints", () => {
  it("stops when a step lands on a breakpoint, before it executes, and can continue past it", () => {
    const computer = new HackComputer(ADD_PROGRAM);
    computer.addBreakpoint(3);
    expect(computer.run(100)).toEqual({ cycles: 3, reason: "breakpoint" });
    expect(computer.pc).toBe(3);
    expect(computer.d).toBe(2);
    expect(computer.run(100).reason).toBe("halted"); // continues through the breakpoint address
    expect(computer.ram[0]).toBe(5);
  });

  it("stops again each time a loop returns to the breakpoint", () => {
    const computer = load("(LOOP)\n@n\nM=M+1\n@LOOP\n0;JMP");
    computer.addBreakpoint(1);
    expect(computer.run(100)).toEqual({ cycles: 1, reason: "breakpoint" });
    expect(computer.run(100)).toEqual({ cycles: 4, reason: "breakpoint" });
    expect(computer.run(100)).toEqual({ cycles: 4, reason: "breakpoint" });
    expect(computer.ram[16]).toBe(2);
  });

  it("can be switched off for a run, removed and cleared", () => {
    const computer = new HackComputer(ADD_PROGRAM);
    computer.addBreakpoint(2);
    computer.addBreakpoint(3);
    expect(computer.run(100, undefined, { useBreakpoints: false }).reason).toBe("halted");
    computer.restart();
    computer.removeBreakpoint(2);
    expect(computer.run(100)).toEqual({ cycles: 3, reason: "breakpoint" });
    computer.restart();
    expect(computer.breakpoints.has(3)).toBe(true); // restart keeps breakpoints
    computer.clearBreakpoints();
    expect(computer.run(100).reason).toBe("halted");
  });

  it("rejects breakpoint addresses outside the ROM", () => {
    const computer = new HackComputer();
    for (const bad of [-1, 32768, 1.5, Number.NaN]) expect(() => computer.addBreakpoint(bad), String(bad)).toThrow(RangeError);
    computer.addBreakpoint(0);
    computer.addBreakpoint(32767);
    expect([...computer.breakpoints]).toEqual([0, 32767]);
  });
});

describe("HackComputer: trace ring buffer", () => {
  const LOOP = "(LOOP)\n@n\nM=M+1\n@LOOP\n0;JMP";

  it("keeps the last 4096 entries, oldest first, with consecutive cycle numbers", () => {
    expect(TRACE_CAPACITY).toBe(4096);
    const computer = load(LOOP);
    expect(computer.run(5000)).toEqual({ cycles: 5000, reason: "maxCycles" });
    expect(computer.traceLength).toBe(4096);
    const trace = computer.trace();
    expect(trace).toHaveLength(4096);
    expect(trace[0].cycle).toBe(904);
    expect(trace[4095].cycle).toBe(4999);
    for (let i = 0; i < trace.length; i++) {
      const cycle = 904 + i;
      if (trace[i].cycle !== cycle) throw new Error(`entry ${i} has cycle ${trace[i].cycle}, expected ${cycle}`);
      if (trace[i].pc !== cycle % 4) throw new Error(`cycle ${cycle} ran pc ${trace[i].pc}`);
      if (cycle % 4 === 1) {
        // M=M+1: the counter was (cycle - 1) / 4 before this instruction
        const write = trace[i].write;
        if (write === undefined || write.address !== 16 || write.before !== (cycle - 1) / 4 || write.after !== (cycle - 1) / 4 + 1) {
          throw new Error(`cycle ${cycle}: unexpected write ${JSON.stringify(write)}`);
        }
      }
    }
    expect(computer.ram[16]).toBe(1250);
  });

  it("trace(n) returns the newest n entries, oldest first; sizes beyond what is kept are clamped", () => {
    const computer = load(LOOP);
    computer.run(10);
    expect(computer.trace(3).map((e) => e.cycle)).toEqual([7, 8, 9]);
    expect(computer.trace(0)).toEqual([]);
    expect(computer.trace(-5)).toEqual([]);
    expect(computer.trace(100).map((e) => e.cycle)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(computer.trace().length).toBe(10);
    computer.run(5000);
    expect(computer.trace(100000)).toHaveLength(4096);
    expect(computer.trace(32).map((e) => e.cycle)).toEqual(Array.from({ length: 32 }, (_, i) => 5010 - 32 + i));
  });

  it("clearTrace empties it without touching the machine", () => {
    const computer = load(LOOP);
    computer.run(10);
    computer.clearTrace();
    expect(computer.trace()).toEqual([]);
    expect(computer.cycle).toBe(10);
  });

  it("entries carry readable disassembly text that matches the word", () => {
    const computer = load(LOOP);
    computer.run(8);
    for (const entry of computer.trace()) expect(entry.text).toBe(disassemble(entry.word));
  });
});

describe("HackComputer: reset, restart and loading", () => {
  it("reset() only sends the pc to 0", () => {
    const computer = new HackComputer(ADD_PROGRAM);
    computer.run(1000);
    computer.reset();
    expect(computer.pc).toBe(0);
    expect(computer.a).toBe(0); // @0 was the last A-instruction that ran
    expect(computer.d).toBe(5);
    expect(computer.ram[0]).toBe(5);
    expect(computer.cycle).toBe(6);
    expect(computer.traceLength).toBe(6);
  });

  it("restart() clears registers, cycle count, RAM, screen, keyboard, faults and trace but keeps ROM and breakpoints", () => {
    const computer = new HackComputer(ADD_PROGRAM);
    computer.addBreakpoint(99);
    computer.run(1000);
    computer.memory.words[20000] = 7;
    computer.pressKey(65);
    computer.restart();
    expect([computer.a, computer.d, computer.pc, computer.cycle]).toEqual([0, 0, 0, 0]);
    expect(computer.ram.every((w) => w === 0)).toBe(true);
    expect(computer.trace()).toEqual([]);
    expect(computer.faultCount).toBe(0);
    expect(computer.rom[0]).toBe(2);
    expect(computer.breakpoints.has(99)).toBe(true);
    expect(computer.run(1000)).toEqual({ cycles: 6, reason: "halted" }); // and it runs the same again
    expect(computer.ram[0]).toBe(5);
  });

  it("loadProgram copies the words, zero-fills the rest of the ROM and does not move the registers", () => {
    const computer = new HackComputer(ADD_PROGRAM);
    computer.run(3);
    computer.loadProgram([7, 8]);
    expect(computer.programLength).toBe(2);
    expect(Array.from(computer.rom.subarray(0, 4))).toEqual([7, 8, 0, 0]);
    expect(computer.pc).toBe(3);
  });

  it("loadProgram accepts exactly 32768 words and a Uint16Array, and rejects bad programs", () => {
    const computer = new HackComputer();
    computer.loadProgram(new Uint16Array(32768));
    expect(computer.programLength).toBe(32768);
    expect(() => computer.loadProgram(new Array<number>(32769).fill(0))).toThrow(RangeError);
    expect(() => computer.loadProgram([0, 65536])).toThrow(/Program word 1 is 65536/);
    expect(() => computer.loadProgram([-1])).toThrow(RangeError);
    expect(() => computer.loadProgram([1.5])).toThrow(RangeError);
    expect(() => computer.loadProgram([Number.NaN])).toThrow(RangeError);
    expect(() => new HackComputer([70000])).toThrow(RangeError);
  });

  it("ram is the memory's word array: 24577 words, with a live 8192-word screen window", () => {
    const computer = new HackComputer();
    expect(computer.ram).toBe(computer.memory.words);
    expect(computer.ram).toHaveLength(24577);
    expect(computer.screenWords()).toHaveLength(8192);
    computer.ram[16384 + 3] = 9;
    expect(computer.screenWords()[3]).toBe(9);
    expect(computer.ramWord(16387)).toBe(9);
    expect(computer.ramWord(99999)).toBe(0);
  });
});

describe("HackComputer: snapshot and restore", () => {
  it("restore returns to the moment of the snapshot, clears the trace, and the run then repeats exactly", () => {
    const computer = new HackComputer(ADD_PROGRAM);
    computer.run(4);
    const snapshot = computer.snapshot();
    expect([snapshot.a, snapshot.d, snapshot.pc, snapshot.cycle]).toEqual([3, 5, 4, 4]);
    computer.run(1000);
    expect(computer.ram[0]).toBe(5);
    computer.restore(snapshot);
    expect([computer.a, computer.d, computer.pc, computer.cycle]).toEqual([3, 5, 4, 4]);
    expect(computer.ram[0]).toBe(0);
    expect(computer.trace()).toEqual([]);
    expect(computer.run(1000)).toEqual({ cycles: 2, reason: "halted" });
    expect(computer.ram[0]).toBe(5);
  });

  it("is a deep copy in both directions", () => {
    const computer = new HackComputer(ADD_PROGRAM);
    computer.run(1000);
    const snapshot = computer.snapshot();
    computer.ram[0] = 999;
    expect(snapshot.ram[0]).toBe(5);
    snapshot.ram[0] = 123;
    expect(computer.ram[0]).toBe(999);
    computer.restore(snapshot);
    expect(computer.ram[0]).toBe(123);
  });

  it("includeRom carries the program: a new computer restored from it runs the same program", () => {
    const source = new HackComputer(ADD_PROGRAM);
    const snapshot = source.snapshot({ includeRom: true });
    expect(snapshot.rom).toHaveLength(32768);
    expect(snapshot.programLength).toBe(8);
    const other = new HackComputer();
    other.restore(snapshot);
    expect(other.run(1000)).toEqual({ cycles: 6, reason: "halted" });
    expect(other.ram[0]).toBe(5);
    expect(source.snapshot().rom).toBeUndefined();
  });

  it("rejects a snapshot whose arrays have the wrong size, leaving the machine alone", () => {
    const computer = new HackComputer(ADD_PROGRAM);
    computer.run(2);
    const good = computer.snapshot();
    expect(() => computer.restore({ ...good, ram: new Uint16Array(10) })).toThrow(RangeError);
    expect(() => computer.restore({ ...good, rom: new Uint16Array(10) })).toThrow(RangeError);
    expect(computer.cycle).toBe(2);
    expect(computer.pc).toBe(2);
  });
});

describe("HackComputer: keyboard and screen", () => {
  it("pressKey puts the code in the keyboard word, release clears it, and a program can read it", () => {
    const computer = load("@KBD\nD=M\n@0\nM=D\n(END)\n@END\n0;JMP");
    computer.pressKey(65);
    expect(computer.ram[24576]).toBe(65);
    expect(computer.keyboard).toBe(65);
    computer.run(100);
    expect(computer.ram[0]).toBe(65);
    computer.release();
    expect(computer.ram[24576]).toBe(0);
    expect(computer.keyboard).toBe(0);
    computer.pressKey(0xffff);
    expect(computer.keyboard).toBe(0xffff);
  });

  it("pressKey rejects anything that is not a key code", () => {
    const computer = new HackComputer();
    for (const bad of [-1, 65536, 1.5, Number.NaN]) expect(() => computer.pressKey(bad), String(bad)).toThrow(RangeError);
    expect(computer.keyboard).toBe(0);
  });

  it("a program that writes the first screen word blackens the 16 leftmost pixels", () => {
    const computer = load("@SCREEN\nM=-1\n(END)\n@END\n0;JMP");
    expect(computer.screenNonZero()).toBe(false);
    computer.run(100);
    expect(computer.ram[16384]).toBe(0xffff);
    expect(computer.screenNonZero()).toBe(true);
    for (let x = 0; x < 16; x++) expect(computer.pixel(x, 0), `x=${x}`).toBe(1);
    expect(computer.pixel(16, 0)).toBe(0);
    expect(computer.pixel(0, 1)).toBe(0);
    const pixels = computer.screenPixels();
    expect(pixels).toHaveLength(131072);
    expect(pixels.reduce((sum, p) => sum + p, 0)).toBe(16);
  });

  it("the first word of row 1 is address 16384 + 32", () => {
    const computer = load("@16416\nM=1\n(END)\n@END\n0;JMP");
    computer.run(100);
    expect(computer.pixel(0, 1)).toBe(1);
    expect(computer.pixel(1, 1)).toBe(0);
    expect(computer.pixel(0, 0)).toBe(0);
  });
});

describe("HackComputer: faults are reported, never undefined behaviour", () => {
  it("reading an unmapped address returns 0, stops run() with a plain message, and names the address and A", () => {
    const computer = load("@30000\nD=M\n(END)\n@END\n0;JMP");
    computer.d = 77;
    const result = computer.run(100);
    expect(result).toEqual({ cycles: 2, reason: "fault" });
    expect(computer.d).toBe(0); // the read returned 0
    expect(computer.faults).toHaveLength(1);
    const fault = computer.faults[0];
    expect(fault).toMatchObject({ kind: "read-unmapped", pc: 1, cycle: 1, address: 30000 });
    expect(fault.message).toMatch(/^Instruction 1 \(D=M\) read address 30000, but nothing is mapped there/);
    expect(fault.hint).toMatch(/M means RAM\[A\]\. A was 30000\./);
  });

  it("writing an unmapped address is ignored and recorded; the trace shows no write", () => {
    const computer = load("@30000\nM=1");
    computer.step();
    const entry = computer.step();
    expect(entry.write).toBeUndefined();
    expect(computer.faults[0]).toMatchObject({ kind: "write-unmapped", address: 30000, pc: 1 });
    expect(computer.faults[0].message).toMatch(/wrote to address 30000/);
    expect(computer.ram.every((w) => w === 0)).toBe(true);
  });

  it("writing the keyboard word is ignored and recorded", () => {
    const computer = load("@KBD\nM=0");
    computer.pressKey(65);
    computer.step();
    computer.step();
    expect(computer.keyboard).toBe(65);
    expect(computer.faults[0]).toMatchObject({ kind: "write-keyboard", address: 24576 });
    expect(computer.faults[0].message).toMatch(/can only read/);
  });

  it("M uses only the low 15 bits of A: A = 40000 reads RAM[7232]; A = 60000 (-> 27232) is unmapped and the hint says so", () => {
    const ok = load("@20000\nD=A\nD=D+A\nA=D\nD=M");
    ok.ram[7232] = 99;
    expect(ok.run(100, undefined, { stopWhenHalted: false })).toEqual({ cycles: 100, reason: "maxCycles" });
    expect(ok.d).toBe(99);
    expect(ok.faultCount).toBe(0);
    const bad = load("@30000\nD=A\nD=D+A\nA=D\nD=M");
    expect(bad.run(100)).toEqual({ cycles: 5, reason: "fault" });
    expect(bad.a).toBe(60000);
    expect(bad.faults[0].address).toBe(27232);
    expect(bad.faults[0].hint).toMatch(/A was 60000; only its low 15 bits \(27232\) form the address/);
  });

  it("no fault when A holds an unmapped value but the instruction does not use M", () => {
    const computer = load("@30000\nD=A\nD=D+A\nD=!A\nAD=A+1");
    expect(computer.run(100, undefined, { endOfProgram: 5 })).toEqual({ cycles: 5, reason: "endOfProgram" });
    expect(computer.faultCount).toBe(0);
  });

  it("a word that is not a valid instruction is still executed as the hardware would, and reported", () => {
    // 100... prefix; a=1 with the computation `0` (not in the table); a=1 with c=111111 (not in the table)
    const computer = new HackComputer([0x8000, 0b1011101010000000, 0xffff]);
    for (let i = 0; i < 3; i++) expect(() => computer.step()).not.toThrow();
    expect(computer.faults.map((f) => f.kind)).toEqual(["invalid-instruction", "invalid-instruction", "invalid-instruction"]);
    expect(computer.faults[0].message).toBe("The word at address 0 (1000000000000000) is not a valid Hack instruction, but it was executed as a C-instruction.");
    expect(computer.faults[0].hint).toMatch(/111 a cccccc ddd jjj/);
    expect(computer.trace(1)[0].text).toBe("invalid 1111111111111111");
  });

  it("run() stops at the first fault unless told not to; faults are capped at 32 but all are counted", () => {
    // each pass of the loop reads one unmapped address: 4 instructions, 1 fault
    const source = "(LOOP)\n@30000\nD=M\n@LOOP\n0;JMP";
    const stops = load(source);
    expect(stops.run(1000)).toEqual({ cycles: 2, reason: "fault" });
    const goes = load(source);
    expect(goes.run(1000, undefined, { stopOnFault: false })).toEqual({ cycles: 1000, reason: "maxCycles" });
    expect(goes.faultCount).toBe(250);
    expect(goes.faults).toHaveLength(32);
    expect(goes.faults[0]).toMatchObject({ pc: 1, cycle: 1 });
    expect(goes.faults[31]).toMatchObject({ pc: 1, cycle: 1 + 4 * 31 });
    goes.clearFaults();
    expect(goes.faults).toHaveLength(0);
    expect(goes.faultCount).toBe(0);
  });
});

describe("HackComputer against the specification reference on random programs", () => {
  const C_WORDS = allSpecCInstructions().map((c) => c.word);

  function randomProgram(seed: number): number[] {
    const rng = createRng(seed);
    const length = rng.int(8, 64);
    const words: number[] = [];
    for (let i = 0; i < length; i++) {
      const roll = rng.int(0, 9);
      if (roll < 3) words.push(rng.int(0, 40));
      else if (roll < 4) words.push(rng.int(16380, 24580));
      else if (roll < 5) words.push(rng.int(0, 32767));
      else words.push(rng.pick(C_WORDS));
    }
    return words;
  }

  const specText = (word: number): string => {
    const d = refDecode(word);
    if (d.kind === "A") return `@${d.value}`;
    if (d.kind === "invalid") return "invalid";
    return `${d.dest === "" ? "" : `${d.dest}=`}${d.comp}${d.jump === "" ? "" : `;${d.jump}`}`;
  };

  it("registers, pc, memory, trace entries and fault counts agree on 200 programs x 300 cycles", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const program = randomProgram(seed);
      const rng = createRng(seed * 7919);
      const key = rng.pick([0, 0, 65, 129, 0xffff]);
      const computer = new HackComputer(program);
      computer.pressKey(key);
      const ram = new Map<number, number>();
      const readRam = (address: number): number => (address < 24576 ? ram.get(address) ?? 0 : address === 24576 ? key : 0);
      const ref: RefState = { a: 0, d: 0, pc: 0 };
      let expectedFaults = 0;

      for (let cycle = 0; cycle < 300; cycle++) {
        const word = ref.pc < program.length ? program[ref.pc] : 0;
        const outcome = refStep(ref, word, readRam);
        const entry = computer.step();
        const where = `seed ${seed} cycle ${cycle} pc ${ref.pc} ${specText(word)}`;
        expect(entry.cycle, where).toBe(cycle);
        expect(entry.pc, where).toBe(ref.pc);
        expect(entry.word, where).toBe(word);
        expect(entry.text, where).toBe(specText(word));
        expect([entry.aBefore, entry.dBefore], where).toEqual([ref.a, ref.d]);
        expect([entry.aAfter, entry.dAfter, entry.pcAfter], where).toEqual([outcome.next.a, outcome.next.d, outcome.next.pc]);
        expect(entry.jumped, where).toBe(outcome.jumped);
        const isC = (word & 0x8000) !== 0;
        expect(entry.out, where).toBe(isC ? outcome.out : undefined);
        const decoded = refDecode(word);
        const readsM = decoded.kind === "C" && decoded.comp.includes("M");
        expect(entry.inM, where).toBe(readsM ? readRam(ref.a % 32768) : undefined);
        if (readsM && ref.a % 32768 > 24576) expectedFaults++;
        if (outcome.write === undefined) {
          expect(entry.write, where).toBeUndefined();
        } else if (outcome.write.address < 24576) {
          expect(entry.write, where).toEqual({ address: outcome.write.address, before: readRam(outcome.write.address), after: outcome.write.value });
          ram.set(outcome.write.address, outcome.write.value);
        } else {
          expect(entry.write, where).toBeUndefined();
          expectedFaults++;
        }
        ref.a = outcome.next.a; ref.d = outcome.next.d; ref.pc = outcome.next.pc;
        expect([computer.a, computer.d, computer.pc], where).toEqual([ref.a, ref.d, ref.pc]);
      }
      expect(computer.faultCount, `seed ${seed} faults`).toBe(expectedFaults);
      for (let address = 0; address < 24576; address++) {
        if (computer.ram[address] !== (ram.get(address) ?? 0)) throw new Error(`seed ${seed}: RAM[${address}] is ${computer.ram[address]}, reference says ${ram.get(address) ?? 0}`);
      }
      expect(computer.ram[24576], `seed ${seed} keyboard`).toBe(key);
    }
  }, 60_000); // about a million comparisons: over the 5 s default on a slower machine

  it("run() gives the same final state as 300 single steps (when it is not stopped early)", () => {
    for (let seed = 1; seed <= 60; seed++) {
      const program = randomProgram(seed);
      const stepped = new HackComputer(program);
      const running = new HackComputer(program);
      for (let i = 0; i < 300; i++) stepped.step();
      running.run(300, undefined, { stopWhenHalted: false, stopOnFault: false, useBreakpoints: false });
      expect([running.a, running.d, running.pc, running.cycle], `seed ${seed}`).toEqual([stepped.a, stepped.d, stepped.pc, stepped.cycle]);
      expect(Array.from(running.ram), `seed ${seed}`).toEqual(Array.from(stepped.ram));
      expect(running.trace(50), `seed ${seed}`).toEqual(stepped.trace(50));
    }
  });
});

describe("HackComputer: speed", () => {
  const LOOP = "(LOOP)\n@n\nM=M+1\n@LOOP\n0;JMP";

  it("runs at least 250,000 cycles per second (the floor; the measured figures are printed)", () => {
    const computer = load(LOOP);
    computer.run(200_000, undefined, { stopWhenHalted: false }); // warm-up
    const cycles = 2_000_000;
    const start = performance.now();
    const result = computer.run(cycles, undefined, { stopWhenHalted: false });
    const seconds = (performance.now() - start) / 1000;
    const rate = result.cycles / seconds;
    expect(result.cycles).toBe(cycles);

    const checked = load(LOOP);
    const start2 = performance.now();
    checked.run(cycles); // default options: halted check on every cycle
    const rateChecked = cycles / ((performance.now() - start2) / 1000);

    const stepping = load(LOOP);
    const start3 = performance.now();
    for (let i = 0; i < 200_000; i++) stepping.step();
    const rateStep = 200_000 / ((performance.now() - start3) / 1000);

    console.info(`HackComputer speed: run() ${Math.round(rate).toLocaleString("en-US")} cycles/s (${(rate / 1e6).toFixed(1)} M/s), `
      + `run() with halted check ${(rateChecked / 1e6).toFixed(1)} M/s, step() returning TraceEntry ${(rateStep / 1e6).toFixed(2)} M/s`);
    expect(rate).toBeGreaterThan(250_000);
    expect(rateChecked).toBeGreaterThan(250_000);
    expect(rateStep).toBeGreaterThan(100_000);
  });
});
