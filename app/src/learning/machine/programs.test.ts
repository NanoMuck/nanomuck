import { describe, expect, it } from "vitest";
import { assemble } from "./assembler";
import type { TraceEntry } from "./cpu";
import {
  describeAddress, formatTraceEntry, MAX_PROGRAM_TEST_CYCLES, ProgramTestError, runAssembly,
  validateProgramTest, type ProgramTest,
} from "./programs";

const ADD = "@R0\nD=M\n@R1\nD=D+M\n@R2\nM=D\n(END)\n@END\n0;JMP";
const COUNTER_LOOP = "(LOOP)\n@x\nM=M+1\n@LOOP\n0;JMP";

function test(partial: Omit<Partial<ProgramTest>, "run"> & { run?: Partial<ProgramTest["run"]> }): ProgramTest {
  return {
    setup: partial.setup ?? {},
    run: { maxCycles: 1000, ...partial.run },
    expect: partial.expect ?? {},
  };
}

describe("runAssembly: a passing program", () => {
  it("runs to the end loop, compares memory, and reports cycles, halted and a plain summary", () => {
    const result = runAssembly(ADD, test({ setup: { ram: { 0: 3, 1: 4 } }, expect: { ram: { 2: 7 } } }));
    expect(result.passed).toBe(true);
    expect(result.cycles).toBe(6);
    expect(result.mismatches).toEqual([]);
    expect(result.timedOut).toBe(false);
    expect(result.halted).toBe(true);
    expect(result.stopReason).toBe("halted");
    expect(result.ranOffEnd).toBe(false);
    expect(result.faults).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.summary).toBe("Passed after 6 cycles. All 1 check matched.");
    expect(result.lastTrace.map((e) => e.text)).toEqual(["@0", "D=M", "@1", "D=D+M", "@2", "M=D"]);
  });

  it("is deterministic: the same program and test give an identical result", () => {
    const t = test({ setup: { ram: { 0: 3, 1: 4 } }, expect: { ram: { 2: 7 } } });
    expect(runAssembly(ADD, t)).toEqual(runAssembly(ADD, t));
  });

  it("accepts assembled words and a Uint16Array instead of source text", () => {
    const words = assemble(ADD).words;
    const t = test({ setup: { ram: { 0: 3, 1: 4 } }, expect: { ram: { 2: 7 } } });
    expect(runAssembly(words, t).passed).toBe(true);
    expect(runAssembly(new Uint16Array(words), t).passed).toBe(true);
    expect(runAssembly(words, t).diagnostics).toEqual([]);
  });

  it("passes assembler warnings through in `diagnostics` without failing the test", () => {
    const result = runAssembly("@R0\nD=M\n@R1\nD=M+D\n@R2\nM=D\n(END)\n@END\n0;JMP", test({ setup: { ram: { 0: 3, 1: 4 } }, expect: { ram: { 2: 7 } } }));
    expect(result.passed).toBe(true);
    expect(result.diagnostics.map((d) => d.severity)).toEqual(["warning"]);
  });

  it("lastTrace holds at most the last 32 instructions, oldest first", () => {
    const result = runAssembly(COUNTER_LOOP, test({ run: { maxCycles: 100, stopWhenHalted: false }, expect: { ram: { 16: 25 } } }));
    expect(result.passed).toBe(true);
    expect(result.lastTrace).toHaveLength(32);
    expect(result.lastTrace[0].cycle).toBe(68);
    expect(result.lastTrace[31].cycle).toBe(99);
    expect(result.lastTrace.map((e) => e.cycle)).toEqual(Array.from({ length: 32 }, (_, i) => 68 + i));
  });

  it("a short run has a short lastTrace", () => {
    const result = runAssembly(ADD, test({ expect: {} }));
    expect(result.lastTrace).toHaveLength(6);
  });

  it("a test that checks nothing says so", () => {
    expect(runAssembly(ADD, test({})).summary).toBe("Passed after 6 cycles. The test checks only that the program runs without a fault.");
  });
});

describe("runAssembly: setup", () => {
  it("negative setup and expected values are two's complement words", () => {
    const copy = "@R0\nD=M\n@R1\nM=D\n(END)\n@END\n0;JMP";
    const result = runAssembly(copy, test({ setup: { ram: { 0: -1 } }, expect: { ram: { 1: -1 } } }));
    expect(result.passed).toBe(true);
    expect(runAssembly(copy, test({ setup: { ram: { 0: -1 } }, expect: { ram: { 1: 65535 } } })).passed).toBe(true);
    const wrong = runAssembly(copy, test({ setup: { ram: { 0: -1 } }, expect: { ram: { 1: 1 } } }));
    expect(wrong.mismatches).toEqual([{ address: 1, expected: 1, actual: 65535 }]);
  });

  it("keyboard sets the keyboard word; so does RAM[24576] in setup.ram", () => {
    const readKey = "@KBD\nD=M\n@R0\nM=D\n(END)\n@END\n0;JMP";
    expect(runAssembly(readKey, test({ setup: { keyboard: 65 }, expect: { ram: { 0: 65 } } })).passed).toBe(true);
    expect(runAssembly(readKey, test({ setup: { ram: { 24576: 66 } }, expect: { ram: { 0: 66 } } })).passed).toBe(true);
    expect(runAssembly(readKey, test({ setup: {}, expect: { ram: { 0: 0 } } })).passed).toBe(true);
  });

  it("setup can fill screen words, and screenNonZero reads them", () => {
    const idle = "(END)\n@END\n0;JMP";
    const blank = runAssembly(idle, test({ expect: { screenNonZero: false } }));
    expect(blank.passed).toBe(true);
    expect(blank.screenNonZero).toBe(false);
    const drawn = runAssembly(idle, test({ setup: { ram: { 16384: 0xffff } }, expect: { screenNonZero: true } }));
    expect(drawn.passed).toBe(true);
    expect(drawn.screenNonZero).toBe(true);
  });

  it("each run starts from a fresh machine: RAM from an earlier run never leaks in", () => {
    const first = runAssembly("@5\nD=A\n@R3\nM=D\n(END)\n@END\n0;JMP", test({ expect: { ram: { 3: 5 } } }));
    expect(first.passed).toBe(true);
    const second = runAssembly("(END)\n@END\n0;JMP", test({ expect: { ram: { 3: 0 } } }));
    expect(second.passed).toBe(true);
  });
});

describe("runAssembly: failures say what differs", () => {
  it("a wrong word names the address (with its register alias), the actual and the expected value", () => {
    const result = runAssembly(ADD, test({ setup: { ram: { 0: 3, 1: 4 } }, expect: { ram: { 2: 8 } } }));
    expect(result.passed).toBe(false);
    expect(result.mismatches).toEqual([{ address: 2, expected: 8, actual: 7 }]);
    expect(result.summary).toBe("Failed after 6 cycles. RAM[2] (R2) is 7, but the test expects 8.");
    expect(result.halted).toBe(true);
    expect(result.timedOut).toBe(false);
  });

  it("negative values are shown as signed numbers with their hex word", () => {
    const result = runAssembly("(END)\n@END\n0;JMP", test({ expect: { ram: { 20: -1 } } }));
    expect(result.summary).toBe("Failed after 0 cycles. RAM[20] is 0, but the test expects -1 (0xFFFF).");
    expect(result.mismatches).toEqual([{ address: 20, expected: 0xffff, actual: 0 }]);
  });

  it("lists up to five differences in address order and counts the rest", () => {
    const expected: Record<number, number> = {};
    for (let address = 30; address >= 20; address--) expected[address] = 1000 + address;
    const result = runAssembly("(END)\n@END\n0;JMP", test({ expect: { ram: expected } }));
    expect(result.mismatches.map((m) => m.address)).toEqual([20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30]);
    expect(result.summary).toBe(
      "Failed after 0 cycles. RAM[20] is 0, but the test expects 1020. RAM[21] is 0, but the test expects 1021. "
      + "RAM[22] is 0, but the test expects 1022. RAM[23] is 0, but the test expects 1023. "
      + "RAM[24] is 0, but the test expects 1024. 6 more memory words differ.",
    );
  });

  it("an infinite loop is a timeout, which fails even when the memory happens to match", () => {
    const result = runAssembly(COUNTER_LOOP, test({ run: { maxCycles: 100 }, expect: { ram: { 16: 25 } } }));
    expect(result.timedOut).toBe(true);
    expect(result.passed).toBe(false);
    expect(result.mismatches).toEqual([]);
    expect(result.cycles).toBe(100);
    expect(result.stopReason).toBe("maxCycles");
    expect(result.halted).toBe(false);
    expect(result.summary).toBe("Failed after 100 cycles. The program was still running after 100 cycles (the program counter is at address 0; the last instruction was 0;JMP). Look for a loop that never ends.");
  });

  it("a fixed-length run (stopWhenHalted false, no stopAtPc) uses all its cycles without timing out", () => {
    const result = runAssembly(COUNTER_LOOP, test({ run: { maxCycles: 100, stopWhenHalted: false }, expect: { ram: { 16: 25 } } }));
    expect(result.timedOut).toBe(false);
    expect(result.passed).toBe(true);
    expect(result.cycles).toBe(100);
    expect(result.stopReason).toBe("maxCycles");
  });

  it("stopWhenHalted false still times out when stopAtPc was asked for and never reached", () => {
    const result = runAssembly(COUNTER_LOOP, test({ run: { maxCycles: 100, stopWhenHalted: false, stopAtPc: 99 } }));
    expect(result.timedOut).toBe(true);
    expect(result.passed).toBe(false);
  });

  it("stopAtPc ends the run when the pc lands there, before that instruction runs", () => {
    const stop = runAssembly(ADD, test({ setup: { ram: { 0: 3, 1: 4 } }, run: { stopAtPc: 5 }, expect: { ram: { 2: 0 } } }));
    expect(stop.passed).toBe(true);
    expect(stop.cycles).toBe(5);
    expect(stop.stopReason).toBe("stopAtPc");
    const later = runAssembly(ADD, test({ setup: { ram: { 0: 3, 1: 4 } }, run: { stopAtPc: 5 }, expect: { ram: { 2: 7 } } }));
    expect(later.passed).toBe(false);
  });

  it("an unmapped read stops the run, names the instruction and tells the learner to check A", () => {
    const result = runAssembly("@30000\nD=M", test({}));
    expect(result.passed).toBe(false);
    expect(result.stopReason).toBe("fault");
    expect(result.cycles).toBe(2);
    expect(result.faults).toHaveLength(1);
    expect(result.summary).toBe(
      "Failed after 2 cycles. The machine stopped: Instruction 1 (D=M) read address 30000, but nothing is mapped there "
      + "(RAM 0..16383, screen 16384..24575, keyboard 24576). The read returned 0. M means RAM[A]. A was 30000. Check the @ instruction before this one.",
    );
  });

  it("screen expectations explain themselves in both directions", () => {
    const idle = "(END)\n@END\n0;JMP";
    expect(runAssembly(idle, test({ expect: { screenNonZero: true } })).summary)
      .toBe("Failed after 0 cycles. The screen is blank, but the test expects some black pixels.");
    expect(runAssembly(idle, test({ setup: { ram: { 16384: 1 } }, expect: { screenNonZero: false } })).summary)
      .toBe("Failed after 0 cycles. The screen has black pixels, but the test expects it to be blank.");
  });

  it("combines several problems in one summary", () => {
    const result = runAssembly(COUNTER_LOOP, test({ run: { maxCycles: 10 }, expect: { ram: { 16: 99 }, screenNonZero: true } }));
    expect(result.passed).toBe(false);
    expect(result.summary).toMatch(/still running after 10 cycles/);
    expect(result.summary).toMatch(/RAM\[16\] is 3, but the test expects 99\./);
    expect(result.summary).toMatch(/screen is blank/);
  });
});

describe("runAssembly: programs that do not assemble, load or end", () => {
  it("assembly errors fail the test without running it, and come back as diagnostics", () => {
    const result = runAssembly("@2\nD=D+2\nX=D", test({}));
    expect(result.passed).toBe(false);
    expect(result.stopReason).toBe("assemblyFailed");
    expect(result.cycles).toBe(0);
    expect(result.lastTrace).toEqual([]);
    expect(result.mismatches).toEqual([]);
    expect(result.diagnostics.filter((d) => d.severity === "error")).toHaveLength(2);
    expect(result.summary).toMatch(/^The program did not assemble, so it was not run\. Line 2: `D\+2` is not a computation the Hack ALU can do\. Did you mean `D\+1`\?/);
    expect(result.summary).toMatch(/\(1 more problem follows\.\)$/);
  });

  it("with several more errors the summary says how many follow", () => {
    expect(runAssembly("X=D\nY=D\nZ=D", test({})).summary).toMatch(/\(2 more problems follow\.\)$/);
  });

  it("machine code that cannot be loaded is reported, not thrown", () => {
    const result = runAssembly([70000], test({}));
    expect(result.passed).toBe(false);
    expect(result.stopReason).toBe("loadFailed");
    expect(result.summary).toBe("The machine code could not be loaded, so it was not run. Program word 0 is 70000, which is not a 16-bit word (0..65535).");
    expect(runAssembly(new Array<number>(32769).fill(0), test({})).summary).toMatch(/does not fit: the ROM holds 32768/);
  });

  it("a program that runs off its end is stopped there, checked, and told how to end properly", () => {
    const result = runAssembly("@5\nD=A\n@R3\nM=D", test({ expect: { ram: { 3: 5 } } }));
    expect(result.passed).toBe(true);
    expect(result.ranOffEnd).toBe(true);
    expect(result.halted).toBe(false);
    expect(result.timedOut).toBe(false);
    expect(result.cycles).toBe(4);
    expect(result.stopReason).toBe("endOfProgram");
    expect(result.summary).toBe(
      "Passed after 4 cycles. The program ran past its last instruction (address 3) without reaching an end-of-program loop, "
      + "so the machine kept executing empty memory. End a program with (END) @END 0;JMP. All 1 check matched.",
    );
  });

  it("an empty program has nothing to run", () => {
    const result = runAssembly("// nothing\n", test({ expect: { ram: { 0: 0 } } }));
    expect(result.passed).toBe(true);
    expect(result.cycles).toBe(0);
    expect(result.ranOffEnd).toBe(true);
    expect(result.summary).toMatch(/The program is empty, so there was nothing to run\./);
  });
});

describe("ProgramTest validation", () => {
  const good: ProgramTest = { setup: {}, run: { maxCycles: 10 }, expect: {} };

  it("accepts a complete test and the largest allowed cycle budget", () => {
    expect(validateProgramTest(good)).toEqual([]);
    expect(validateProgramTest({ setup: { ram: { 0: 1, 24576: 65 }, keyboard: undefined }, run: { maxCycles: MAX_PROGRAM_TEST_CYCLES, stopAtPc: 32767, stopWhenHalted: false }, expect: { ram: { 16384: -1 }, screenNonZero: true } })).toEqual([]);
  });

  const bad: Array<[string, unknown, RegExp]> = [
    ["null", null, /must be an object/],
    ["no setup", { run: { maxCycles: 1 }, expect: {} }, /setup is missing/],
    ["no run", { setup: {}, expect: {} }, /run is missing/],
    ["no expect", { setup: {}, run: { maxCycles: 1 } }, /expect is missing/],
    ["maxCycles 0", { ...good, run: { maxCycles: 0 } }, /run\.maxCycles is 0/],
    ["maxCycles fractional", { ...good, run: { maxCycles: 1.5 } }, /run\.maxCycles is 1\.5/],
    ["maxCycles too large", { ...good, run: { maxCycles: MAX_PROGRAM_TEST_CYCLES + 1 } }, /from 1 to 50000000/],
    ["maxCycles a string", { ...good, run: { maxCycles: "10" } }, /run\.maxCycles is 10/],
    ["maxCycles missing", { ...good, run: {} }, /run\.maxCycles is undefined/],
    ["stopAtPc negative", { ...good, run: { maxCycles: 1, stopAtPc: -1 } }, /run\.stopAtPc is -1/],
    ["stopAtPc too large", { ...good, run: { maxCycles: 1, stopAtPc: 32768 } }, /run\.stopAtPc is 32768/],
    ["stopWhenHalted not boolean", { ...good, run: { maxCycles: 1, stopWhenHalted: "yes" } }, /stopWhenHalted must be true or false/],
    ["setup.ram not an object", { ...good, setup: { ram: 5 } }, /setup\.ram must be an object/],
    ["setup.ram unmapped address", { ...good, setup: { ram: { 24577: 1 } } }, /setup\.ram has the key "24577"/],
    ["setup.ram junk key", { ...good, setup: { ram: { abc: 1 } } }, /key "abc"/],
    ["setup.ram value too big", { ...good, setup: { ram: { 0: 70000 } } }, /setup\.ram\[0\] is 70000/],
    ["setup.ram fractional value", { ...good, setup: { ram: { 0: 1.5 } } }, /setup\.ram\[0\] is 1\.5/],
    ["setup.keyboard negative", { ...good, setup: { keyboard: -1 } }, /setup\.keyboard is -1/],
    ["keyboard set twice", { ...good, setup: { keyboard: 65, ram: { 24576: 66 } } }, /sets the keyboard twice/],
    ["expect.ram unmapped", { ...good, expect: { ram: { 30000: 0 } } }, /expect\.ram has the key "30000"/],
    ["expect.ram bad value", { ...good, expect: { ram: { 0: Number.NaN } } }, /expect\.ram\[0\] is NaN/],
    ["screenNonZero not boolean", { ...good, expect: { screenNonZero: 1 } }, /screenNonZero must be true or false/],
  ];
  for (const [name, value, message] of bad) {
    it(`rejects ${name}`, () => {
      const problems = validateProgramTest(value as ProgramTest);
      expect(problems.length, name).toBeGreaterThan(0);
      expect(problems.join(" | "), name).toMatch(message);
    });
  }

  it("runAssembly throws ProgramTestError (a mistake in the test, not in the program) and lists every problem", () => {
    const broken = { setup: { ram: { 99999: 1 } }, run: { maxCycles: 0 }, expect: {} } as ProgramTest;
    let caught: unknown;
    try {
      runAssembly(ADD, broken);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ProgramTestError);
    expect(caught).toBeInstanceOf(Error);
    const problems = (caught as ProgramTestError).problems;
    expect(problems).toHaveLength(2);
    expect((caught as ProgramTestError).message).toMatch(/^Invalid program test: /);
    expect((caught as ProgramTestError).name).toBe("ProgramTestError");
  });
});

describe("describeAddress and formatTraceEntry", () => {
  it("names registers, screen words and the keyboard", () => {
    expect(describeAddress(0)).toBe("RAM[0] (R0)");
    expect(describeAddress(15)).toBe("RAM[15] (R15)");
    expect(describeAddress(16)).toBe("RAM[16]");
    expect(describeAddress(100)).toBe("RAM[100]");
    expect(describeAddress(16384)).toBe("RAM[16384] (screen row 0, pixels 0-15)");
    expect(describeAddress(16384 + 33)).toBe("RAM[16417] (screen row 1, pixels 16-31)");
    expect(describeAddress(24575)).toBe("RAM[24575] (screen row 255, pixels 496-511)");
    expect(describeAddress(24576)).toBe("RAM[24576] (KBD, the keyboard)");
  });

  const entry = (over: Partial<TraceEntry>): TraceEntry => ({
    cycle: 0, pc: 0, word: 0, text: "@0", aBefore: 0, aAfter: 0, dBefore: 0, dAfter: 0, jumped: false, pcAfter: 1, ...over,
  });

  it("shows only what changed, with signed numbers", () => {
    expect(formatTraceEntry(entry({ cycle: 3, pc: 3, text: "@2", aAfter: 2 }))).toBe("3: [3] @2  A 0 -> 2");
    expect(formatTraceEntry(entry({ cycle: 1, pc: 1, text: "D=-1", dAfter: 0xffff }))).toBe("1: [1] D=-1  D 0 -> -1");
    expect(formatTraceEntry(entry({ cycle: 5, pc: 5, text: "M=D", write: { address: 0, before: 0, after: 5 } }))).toBe("5: [5] M=D  RAM[0] 0 -> 5");
    expect(formatTraceEntry(entry({ cycle: 7, pc: 7, text: "0;JMP", jumped: true, pcAfter: 6 }))).toBe("7: [7] 0;JMP  jump to 6");
    expect(formatTraceEntry(entry({ cycle: 8, pc: 8, text: "AD=D+1", aBefore: 1, aAfter: 2, dBefore: 1, dAfter: 2 }))).toBe("8: [8] AD=D+1  A 1 -> 2, D 1 -> 2");
    expect(formatTraceEntry(entry({ cycle: 9, pc: 9, text: "D=D" }))).toBe("9: [9] D=D");
  });
});
