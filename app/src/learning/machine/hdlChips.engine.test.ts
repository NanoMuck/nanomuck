// The machine chips inside a design built by the HDL engine (hdl/): a learner-style Computer wired from
// CPU + Memory + ROM32K parts. This is the situation the per-pin dependency maps exist for: the data memory
// output feeds the CPU, the CPU output feeds the data memory, and only a map that says "Memory.out reads
// address, not in" and "CPU.addressM and CPU.pc read nothing" lets the loop through.
//
// hdlChips.test.ts covers the chips on their own through the instance protocol (hdl/types.ts only); this
// file imports the engine's public API (hdl/index.ts: Machine, makeLibrary, describeChip) as described in
// docs/NAND_COURSE_ARCHITECTURE.md section 2.

import { describe, expect, it } from "vitest";
import { Machine, describeChip, makeLibrary, registerBuiltin } from "../hdl";
import { ASM_SOLUTIONS, HDL_SOLUTIONS, describeWithSolutions } from "../testSolutions";
import { assemble } from "./assembler";
import { HackComputer } from "./cpu";
import { CPU_CHIP, registerMachineChips, type MemoryInstance, type Rom32kInstance } from "./hdlChips";
import { MEMORY_WORDS } from "./memory";
import type { TestProgram } from "./programFamilies";
import { TEST_PROGRAMS } from "./testPrograms";

registerMachineChips();

/** The wiring is the answer to a project of the course: an empty text where the solutions are not there. */
const COMPUTER = HDL_SOLUTIONS.COMPUTER_ALL_PINS;

interface Built {
  machine: Machine;
  rom: Rom32kInstance;
  memory: MemoryInstance;
}

/** Builds the Computer from parts and loads a program into its ROM (the engine does not know the ROM changed, so eval() settles it). */
function build(program: ArrayLike<number>): Built {
  const result = Machine.build(COMPUTER, makeLibrary({}));
  const errors = result.diagnostics.filter((d) => d.severity === "error");
  expect(errors, JSON.stringify(errors)).toEqual([]);
  if (result.machine === undefined) throw new Error("the Computer did not build");
  const rom = result.machine.builtin("ROM32K") as Rom32kInstance | undefined;
  const memory = result.machine.builtin("Memory") as MemoryInstance | undefined;
  if (rom === undefined || memory === undefined) throw new Error("ROM32K or Memory not found in the design");
  rom.load(program);
  result.machine.eval();
  return { machine: result.machine, rom, memory };
}

describeWithSolutions("a Computer wired from CPU, Memory and ROM32K parts", () => {
  it("builds with no error: the per-pin maps let CPU.outM -> Memory.in ... Memory.out -> CPU.inM through", () => {
    const result = Machine.build(COMPUTER, makeLibrary({}));
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const machine = result.machine;
    expect(machine).toBeDefined();
    expect(machine?.clocked).toBe(true);
    expect(machine?.inputs).toEqual([{ name: "reset", width: 1 }]);
    expect(machine?.outputs.map((p) => `${p.name}[${p.width}]`)).toEqual(["pc[15]", "addressM[15]", "outM[16]", "writeM[1]"]);
    expect(machine?.builtins().map((b) => b.chip).sort()).toEqual(["CPU", "Memory", "ROM32K"]);
  });

  it("the same wiring with a CPU that declares no per-pin map is rejected as a combinational loop (why the maps matter)", () => {
    registerBuiltin({ ...CPU_CHIP, name: "CpuWithoutMap", comb: undefined });
    const source = COMPUTER.replace("CHIP Computer2", "CHIP Computer3").replace("CPU(", "CpuWithoutMap(");
    const result = Machine.build(source, makeLibrary({}));
    expect(result.machine).toBeUndefined();
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((d) => d.code === "elab.comb-loop" || /Combinational loop/.test(d.message)), JSON.stringify(errors)).toBe(true);
  });

  it("runs 2 + 3 -> RAM[0]: six steps through the engine's tick and tock", () => {
    const { machine, memory } = build([0x0002, 0xec10, 0x0003, 0xe090, 0x0000, 0xe308]); // @2 D=A @3 D=D+A @0 M=D
    machine.set("reset", 0);
    for (let i = 0; i < 5; i++) machine.step();
    expect(machine.get("pc")).toBe(5);
    expect(memory.peek(0)).toBe(0);
    expect(machine.get("writeM")).toBe(1); // M=D is the instruction about to run
    expect(machine.get("outM")).toBe(5);
    expect(machine.get("addressM")).toBe(0);
    machine.tick();
    expect(memory.peek(0)).toBe(0); // sampled, not stored yet
    expect(machine.get("pc")).toBe(5);
    machine.tock();
    expect(memory.peek(0)).toBe(5);
    expect(machine.get("pc")).toBe(6);
    expect(machine.cycle).toBe(6);
  });

  it("the engine reads memory back into the CPU: RAM[1] = RAM[0] + 7 with RAM[0] prepared by the test", () => {
    // @0 D=M @7 D=D+A @1 M=D
    const { machine, memory } = build([0x0000, 0xfc10, 0x0007, 0xe090, 0x0001, 0xe308]);
    memory.poke(0, 100);
    machine.eval();
    machine.set("reset", 0);
    for (let i = 0; i < 6; i++) machine.step();
    expect(memory.peek(1)).toBe(107);
    expect(memory.peek(0)).toBe(100);
  });

  it("reset = 1 restarts the program; machine.reset() is a power-up that clears memory but keeps the ROM", () => {
    const { machine, memory } = build([0x0005, 0xec10, 0x0000, 0xe308, 0x0003]); // @5 D=A @0 M=D @3
    machine.set("reset", 0);
    for (let i = 0; i < 5; i++) machine.step();
    expect(memory.peek(0)).toBe(5);
    expect(machine.get("pc")).toBe(5);
    machine.set("reset", 1);
    machine.step();
    expect(machine.get("pc")).toBe(0);
    expect(memory.peek(0)).toBe(5); // a reset line does not erase memory
    machine.reset();
    expect(memory.peek(0)).toBe(0);
    expect(machine.get("pc")).toBe(0);
    expect(machine.cycle).toBe(0);
    machine.set("reset", 0);
    machine.eval();
    machine.step(); // the program is still in the ROM: @5
    expect(machine.get("pc")).toBe(1);
  });

  it("the screen is reachable: M=-1 at 16384 blackens the first 16 pixels", () => {
    const { machine, memory } = build([0x4000, 0xee88]); // @16384 M=-1
    machine.set("reset", 0);
    machine.step();
    machine.step();
    const pixels = memory.screenPixels();
    expect(Array.from(pixels.subarray(0, 16)).every((p) => p === 1)).toBe(true);
    expect(pixels.reduce((sum, p) => sum + p, 0)).toBe(16);
  });

  it("an unmapped address becomes a runtime note of the simulation (harmless while A just holds a constant)", () => {
    const { machine } = build([0x7530, 0xec10]); // @30000 D=A
    machine.set("reset", 0);
    machine.step(); // A = 30000, so addressM = 30000 and the Memory output is looked up
    expect(machine.get("addressM")).toBe(30000);
    const notes = machine.notes.filter((n) => /nothing is mapped there/.test(n.message));
    expect(notes.length).toBeGreaterThan(0);
    expect(notes[0].path).toMatch(/Memory/);
    expect(notes[0].message).toMatch(/Harmless if the CPU does not use M in this cycle/);
    expect(machine.diagnostics().some((d) => d.code === "run.note" && /nothing is mapped there/.test(d.message))).toBe(true);
    // one note, not one per cycle: D=A runs with A still 30000, then the empty ROM executes @0
    machine.step();
    expect(machine.get("addressM")).toBe(30000);
    expect(machine.notes.filter((n) => /nothing is mapped there/.test(n.message))).toHaveLength(notes.length);
    machine.step();
    // the machine carried on
    expect(machine.get("pc")).toBe(3);
    expect(machine.get("addressM")).toBe(0);
  });
});

describeWithSolutions("a Computer wired from parts: speed", () => {
  it("runs at least 100,000 cycles per second through Machine.step (the floor; the measured figure is printed)", () => {
    const { machine, memory } = build(assemble("(LOOP)\n@n\nM=M+1\n@LOOP\n0;JMP").words);
    machine.set("reset", 0);
    for (let i = 0; i < 20_000; i++) machine.step(); // warm-up
    const cycles = 100_000;
    const start = performance.now();
    for (let i = 0; i < cycles; i++) machine.step();
    const rate = cycles / ((performance.now() - start) / 1000);
    console.info(`Engine Computer (CPU + Memory + ROM32K parts) speed: ${Math.round(rate).toLocaleString("en-US")} cycles/s through Machine.step`);
    expect(machine.cycle).toBe(120_000);
    expect(memory.peek(16)).toBe(30_000); // the variable `n` (RAM[16]) counts the loop: 120,000 cycles / 4 instructions per pass
    expect(rate).toBeGreaterThan(100_000);
  });
});

/** One test for each halting program: run on both machines, case by case. */
function testsOfSameMemory(programs: readonly TestProgram[], picked: readonly string[]): void {
  for (const name of picked) {
    it(`${name}: identical RAM after the program halts, on 10 cases`, () => {
      const fixture = programs.find((f) => f.name === name);
      if (fixture === undefined) throw new Error(`no program ${name}`);
      const words = assemble(fixture.source).words;
      for (const c of fixture.family(31337).slice(0, 10)) {
        const emulator = new HackComputer(words);
        const { machine, memory } = build(words);
        for (const [key, value] of Object.entries(c.test.setup.ram ?? {})) {
          emulator.memory.write(Number(key), value);
          memory.poke(Number(key), value);
        }
        machine.eval();
        machine.set("reset", 0);
        const outcome = emulator.run(c.test.run.maxCycles, undefined, { stopWhenHalted: true, endOfProgram: words.length });
        expect(outcome.reason, `${name} ${c.label}`).toBe("halted");
        for (let i = 0; i < outcome.cycles; i++) machine.step();
        expect(machine.cycle).toBe(emulator.cycle);
        expect(machine.get("pc"), `${name} ${c.label} pc`).toBe(emulator.pc);
        let differs = -1;
        for (let address = 0; address < MEMORY_WORDS && differs < 0; address++) {
          if (memory.peek(address) !== emulator.ramWord(address)) differs = address;
        }
        expect(differs, `${name} ${c.label}: first RAM word that differs`).toBe(-1);
        for (const [key, value] of Object.entries(c.test.expect.ram ?? {})) {
          expect(memory.peek(Number(key)), `${name} ${c.label} RAM[${key}]`).toBe(value & 0xffff);
        }
      }
    });
  }
}

describeWithSolutions("the same made-up programs on the engine's Computer and on HackComputer", () => testsOfSameMemory(TEST_PROGRAMS, ["common_divisor", "running_totals", "screen_stripe"]));
describeWithSolutions("the same fixture programs on the engine's Computer and on HackComputer", () =>
  testsOfSameMemory(ASM_SOLUTIONS, ["add_cells", "max_of_two", "sum_to_n", "count_set_bits", "min_of_array", "copy_array"]));

describe("describeChip names the machine chips as references", () => {
  it("shows kind, pins and the per-pin dependency maps the architecture document lists", () => {
    const cpu = describeChip("CPU");
    expect(cpu?.kind).toBe("reference");
    expect(cpu?.clocked).toBe(true);
    expect(cpu?.inputs.map((p) => `${p.name}[${p.width}]`)).toEqual(["inM[16]", "instruction[16]", "reset[1]"]);
    expect(cpu?.comb).toEqual({ outM: ["instruction", "inM"], writeM: ["instruction", "inM"], addressM: [], pc: [] });
    expect(describeChip("Memory")?.comb).toEqual({ out: ["address"] });
    expect(describeChip("ROM32K")?.comb).toEqual({ out: ["address"] });
    expect(describeChip("ROM32K")?.clocked).toBe(false);
    expect(describeChip("Computer")?.kind).toBe("reference");
    expect(describeChip("Computer")?.outputs).toEqual([]);
    expect(describeChip("Keyboard")?.inputs).toEqual([]);
    for (const name of ["ROM32K", "Screen", "Keyboard", "Memory", "CPU", "Computer"]) {
      const description = describeChip(name);
      expect(description?.summary, name).toMatch(/^Reference chip:/);
      for (const pin of [...(description?.inputs ?? []), ...(description?.outputs ?? [])]) {
        expect(pin.description, `${name}.${pin.name}`).not.toMatch(/^(Input|Output) pin\.$/);
      }
    }
  });
});
