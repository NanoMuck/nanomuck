import { beforeAll, describe, expect, it } from "vitest";
import { assemble } from "../machine/assembler";
import { registerMachineChips } from "../machine/hdlChips";
import { HDL_SOLUTIONS, describeWithSolutions } from "../testSolutions";
import { makeLibrary } from "./library";
import { Machine } from "./simulate";

// The reference chips of machine/ (CPU, Memory, ROM32K) wired together in the chip language and run on
// this engine. This is the case per-pin loop detection exists for: CPU.outM feeds Memory.in, and
// Memory.out feeds CPU.inM, which is only a loop if every output is taken to depend on every input.
// The wiring is the answer to a project of the course, so it comes from ../testSolutions.ts.
// The program words come from machine/assembler.ts; expected results are plain arithmetic.

interface RomLike { load(words: ArrayLike<number>): void }
interface MemoryLike { peek(address: number): number }

function computer(program: string): { machine: Machine; ram: (address: number) => number } {
  const assembled = assemble(program);
  expect(assembled.diagnostics).toEqual([]);
  const built = Machine.build(HDL_SOLUTIONS.COMPUTER, makeLibrary({}));
  expect(built.diagnostics).toEqual([]);
  const machine = built.machine!;
  (machine.builtin("ROM32K") as unknown as RomLike).load(assembled.words);
  const memory = machine.builtin("Memory") as unknown as MemoryLike;
  return { machine, ram: address => memory.peek(address) };
}

describeWithSolutions("a computer wired from the machine reference chips", () => {
  beforeAll(() => registerMachineChips());

  it("builds without a loop error, with three built-in parts and no gates", () => {
    const { machine } = computer("@0\n0;JMP\n");
    expect(machine.stats).toMatchObject({ nands: 0, dffs: 0, builtins: 3, instances: 1, depth: 1 });
    expect(machine.clocked).toBe(true);
    expect(machine.builtins().map(b => b.chip).sort()).toEqual(["CPU", "Memory", "ROM32K"]);
  });

  it("adds 2 and 3 into RAM[0], then spins at the end of the program (pc follows the hand-counted path)", () => {
    // 0 @2   1 D=A   2 @3   3 D=D+A   4 @0   5 M=D   6 @END(6)   7 0;JMP
    const { machine, ram } = computer("@2\nD=A\n@3\nD=D+A\n@0\nM=D\n(END)\n@END\n0;JMP\n");
    const pcs: number[] = [machine.get("pc")];
    for (let i = 0; i < 12; i++) { machine.step(); pcs.push(machine.get("pc")); }
    expect(pcs).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 6, 7, 6, 7, 6]);
    expect(ram(0)).toBe(2 + 3);
    expect(machine.notes).toEqual([]);
  });

  it("sums 1..10 in a loop with variables, and reaches the halting spin", () => {
    const program = [
      "@i", "M=1", "@sum", "M=0",
      "(LOOP)", "@i", "D=M", "@10", "D=D-A", "@STOP", "D;JGT",
      "@i", "D=M", "@sum", "M=D+M", "@i", "M=M+1", "@LOOP", "0;JMP",
      "(STOP)", "@STOP", "0;JMP",
    ].join("\n");
    const { machine, ram } = computer(program);
    for (let i = 0; i < 400; i++) machine.step();
    expect(ram(17)).toBe(55);          // sum is the second variable, address 17
    expect(ram(16)).toBe(11);          // i stops at 11
  });

  it("reset sends the pc back to 0 at the next clock edge", () => {
    const { machine } = computer("@0\nD=A\n@0\n0;JMP\n");
    for (let i = 0; i < 3; i++) machine.step();
    expect(machine.get("pc")).not.toBe(0);
    machine.set("reset", 1);
    machine.step();
    expect(machine.get("pc")).toBe(0);
    machine.set("reset", 0);
    machine.step();
    expect(machine.get("pc")).toBe(1);
  });

  it("runs the reference-chip computer at well over 20,000 cycles per second", () => {
    const { machine } = computer("(SPIN)\n@SPIN\n0;JMP\n");
    for (let i = 0; i < 2000; i++) machine.step();       // warm up
    const cycles = 30_000;
    const started = performance.now();
    for (let i = 0; i < cycles; i++) machine.step();
    const rate = (cycles / (performance.now() - started)) * 1000;
    console.log(`[hdl perf] CPU + Memory + ROM32K reference computer: ${Math.round(rate).toLocaleString("en-US")} cycles/s`);
    expect(rate).toBeGreaterThanOrEqual(20_000);
  });
});

describe("a loop through the machine reference chips", () => {
  beforeAll(() => registerMachineChips());

  it("still catches a real combinational loop through the Memory: its address computed from its own out", () => {
    const loop = `CHIP Bad { IN a[16]; OUT out[16]; PARTS:
      Memory(in=a, load=false, address=m[0..14], out=m);
      Or16(a=m, b=false, out=out);
    }`;
    const built = Machine.build(loop, makeLibrary({}));
    expect(built.machine).toBeUndefined();
    expect(built.diagnostics.map(d => d.code)).toEqual(["elab.comb-loop"]);
    expect(built.diagnostics[0].message).toBe("Combinational loop: m[0] -> m[0].");
    expect(built.diagnostics[0].hint).toContain("m[0] feeds m[0] through Memory (line 2)");
  });
});
