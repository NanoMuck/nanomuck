import { describe, expect, it } from "vitest";
import { cpuStep, type CpuState, type CpuStepResult } from "./cpu";
import { createRng } from "./prng";
import { allSpecCInstructions, refDecode, refStep } from "./testSupport";

/** `W("111 0 110000 010 000")`: a word written out field by field, spaces ignored. */
function W(text: string): number {
  return parseInt(text.replace(/ /g, ""), 2);
}

const A_PLUS_1_JMP = W("111 0 110111 100 111"); // A=A+1;JMP
const D_JGT = W("111 0 001100 000 001"); // D;JGT
const ZERO_JMP = W("111 0 101010 000 111"); // 0;JMP

const state = (a: number, d: number, pc: number): CpuState => ({ a, d, pc });

describe("cpuStep: hand-derived cases", () => {
  it("A-instruction @21 loads A, keeps D, advances pc and writes nothing", () => {
    expect(cpuStep(state(5, 9, 3), 21, 999, false)).toEqual({
      a: 21, d: 9, pc: 4, outM: 0, writeM: false, addressM: 5, jumped: false, zr: 0, ng: 0,
    });
  });

  it("D=A copies A into D and ignores inM", () => {
    const r = cpuStep(state(7, 1, 10), W("111 0 110000 010 000"), 999, false);
    expect(r).toMatchObject({ a: 7, d: 7, pc: 11, outM: 7, writeM: false, addressM: 7, jumped: false });
  });

  it("M=D+1 asks for a write of D+1 at address A and leaves the registers alone", () => {
    const r = cpuStep(state(7, 5, 0), W("111 0 011111 001 000"), 0, false);
    expect(r).toMatchObject({ a: 7, d: 5, pc: 1, outM: 6, writeM: true, addressM: 7 });
  });

  it("AM=M-1 writes at the OLD A, then A becomes the new value", () => {
    const r = cpuStep(state(100, 3, 20), W("111 1 110010 101 000"), 50, false);
    expect(r).toMatchObject({ outM: 49, writeM: true, addressM: 100, a: 49, d: 3, pc: 21 });
  });

  it("AD=A+1 updates both A and D from the same ALU output", () => {
    const r = cpuStep(state(3, 0, 0), W("111 0 110111 110 000"), 0, false);
    expect(r).toMatchObject({ a: 4, d: 4, writeM: false, outM: 4 });
  });

  it("the ALU sees A before the instruction: A=A+1;JMP jumps to the old A, not to A+1", () => {
    const r = cpuStep(state(10, 0, 3), A_PLUS_1_JMP, 0, false);
    expect(r).toMatchObject({ a: 11, pc: 10, jumped: true, outM: 11, writeM: false });
  });

  it("D;JGT jumps to A when D is positive, and only then", () => {
    expect(cpuStep(state(20, 5, 1), D_JGT, 0, false)).toMatchObject({ pc: 20, jumped: true });
    expect(cpuStep(state(20, 0, 1), D_JGT, 0, false)).toMatchObject({ pc: 2, jumped: false });
    expect(cpuStep(state(20, 0xfffd, 1), D_JGT, 0, false)).toMatchObject({ pc: 2, jumped: false }); // -3
    expect(cpuStep(state(20, 0x8000, 1), D_JGT, 0, false)).toMatchObject({ pc: 2, jumped: false }); // -32768
    expect(cpuStep(state(20, 0x7fff, 1), D_JGT, 0, false)).toMatchObject({ pc: 20, jumped: true });
  });

  it("D=D+M uses inM as the second operand, wraps, and reports the flags", () => {
    const r = cpuStep(state(4, 0xffff, 0), W("111 1 000010 010 000"), 1, false);
    expect(r).toMatchObject({ d: 0, outM: 0, zr: 1, ng: 0, writeM: false });
  });

  it("inM is ignored when the a bit is 0, and A is ignored when the a bit is 1", () => {
    const useA = cpuStep(state(0x1234, 0, 0), W("111 0 110000 010 000"), 0xffff, false); // D=A
    expect(useA.d).toBe(0x1234);
    const useM = cpuStep(state(0x1234, 0, 0), W("111 1 110000 010 000"), 0xffff, false); // D=M
    expect(useM.d).toBe(0xffff);
  });

  it("M=-1 asks to write 0xffff", () => {
    const r = cpuStep(state(9, 0, 0), W("111 0 111010 001 000"), 0, false);
    expect(r).toMatchObject({ outM: 0xffff, writeM: true, addressM: 9, ng: 1, zr: 0 });
  });

  it("a computation with no destination changes nothing but the pc", () => {
    const r = cpuStep(state(8, 8, 8), W("111 0 000010 000 000"), 0, false); // D+A
    expect(r).toMatchObject({ a: 8, d: 8, pc: 9, writeM: false, outM: 16 });
  });
});

describe("cpuStep: every jump against every sign of the ALU output", () => {
  // Rows: jump mnemonic bits; columns: output negative, zero, positive. Written out by hand.
  const table: Array<[string, string, [boolean, boolean, boolean]]> = [
    ["no jump", "000", [false, false, false]],
    ["JGT", "001", [false, false, true]],
    ["JEQ", "010", [false, true, false]],
    ["JGE", "011", [false, true, true]],
    ["JLT", "100", [true, false, false]],
    ["JNE", "101", [true, false, true]],
    ["JLE", "110", [true, true, false]],
    ["JMP", "111", [true, true, true]],
  ];
  const outputs: Array<[string, number]> = [["negative", 0xfff6], ["zero", 0], ["positive", 10]];

  for (const [name, bits, expected] of table) {
    it(`${name} (${bits}) on D = -10, 0, +10`, () => {
      const word = W(`111 0 001100 000 ${bits}`); // comp D, no dest
      outputs.forEach(([label, d], column) => {
        const r = cpuStep(state(40, d, 5), word, 0, false);
        expect(r.jumped, `${name} with ${label} output`).toBe(expected[column]);
        expect(r.pc, `${name} with ${label} output`).toBe(expected[column] ? 40 : 6);
      });
    });
  }
});

describe("cpuStep: reset, wrapping and pin widths", () => {
  it("reset sends the pc to 0 for an A-instruction, a plain C-instruction and a jump", () => {
    expect(cpuStep(state(0, 0, 50), 21, 0, true).pc).toBe(0);
    expect(cpuStep(state(0, 0, 50), W("111 0 110000 010 000"), 0, true).pc).toBe(0);
    const jump = cpuStep(state(30, 0, 50), ZERO_JMP, 0, true);
    expect(jump.pc).toBe(0);
    expect(jump.jumped).toBe(false); // the reset overrides the jump
  });

  it("reset leaves the rest of the instruction alone: A, D and the memory write still happen", () => {
    const r = cpuStep(state(7, 5, 9), W("111 0 011111 111 000"), 0, true); // AMD=D+1
    expect(r).toMatchObject({ a: 6, d: 6, outM: 6, writeM: true, addressM: 7, pc: 0 });
    expect(cpuStep(state(0, 9, 3), 21, 0, true).a).toBe(21);
  });

  it("pc is 15 bits: it wraps from 32767 to 0 for every kind of step", () => {
    expect(cpuStep(state(0, 0, 32767), 5, 0, false).pc).toBe(0);
    expect(cpuStep(state(0, 0, 32767), W("111 0 110000 010 000"), 0, false).pc).toBe(0);
    expect(cpuStep(state(0, 0, 32766), 5, 0, false).pc).toBe(32767);
  });

  it("a jump uses the low 15 bits of A as its target", () => {
    expect(cpuStep(state(0x8005, 0, 1), ZERO_JMP, 0, false).pc).toBe(5);
    expect(cpuStep(state(0xffff, 0, 1), ZERO_JMP, 0, false).pc).toBe(0x7fff);
    expect(cpuStep(state(0x8000, 0, 1), ZERO_JMP, 0, false).pc).toBe(0);
  });

  it("addressM is the low 15 bits of the old A", () => {
    expect(cpuStep(state(0xffff, 0, 0), 5, 0, false).addressM).toBe(0x7fff);
    expect(cpuStep(state(0x8000, 0, 0), 5, 0, false).addressM).toBe(0);
    expect(cpuStep(state(24576, 0, 0), W("111 0 101010 001 000"), 0, false)).toMatchObject({ addressM: 24576, writeM: true });
  });

  it("masks out-of-range register and input values to their widths", () => {
    const r = cpuStep(state(0x1_0005, 0x2_0003, 0x8_0001), W("111 1 000010 010 000"), 0x1_0002, false); // D=D+M
    expect(r).toMatchObject({ d: 5, pc: 2, a: 5 });
  });

  it("every word with bit 15 set runs as a C-instruction that ignores bits 14 and 13 (the hardware decodes only bit 15)", () => {
    const rng = createRng(8);
    for (let i = 0; i < 500; i++) {
      const low = rng.word() & 0x1fff;
      const s = state(rng.word(), rng.word(), rng.int(0, 32767));
      const a = cpuStep(s, 0x8000 | low, rng.word(), false);
      const b = cpuStep(s, 0xe000 | low, rng.word(), false);
      // inM differs between the calls, so compare only when the instruction does not read M
      if ((low & 0x1000) === 0) expect(a).toEqual(b);
    }
  });
});

describe("cpuStep: purity", () => {
  it("does not modify its state argument and returns a fresh object each call", () => {
    const frozen = Object.freeze({ a: 7, d: 5, pc: 9 });
    const first = cpuStep(frozen, W("111 0 011111 111 111"), 0, false);
    const second = cpuStep(frozen, W("111 0 011111 111 111"), 0, false);
    expect(frozen).toEqual({ a: 7, d: 5, pc: 9 });
    expect(first).toEqual(second);
    expect(first).not.toBe(second);
  });

  it("is deterministic: the same inputs give the same outputs", () => {
    const rng = createRng(42);
    for (let i = 0; i < 500; i++) {
      const s = state(rng.word(), rng.word(), rng.int(0, 32767));
      const word = rng.word();
      const inM = rng.word();
      const reset = rng.bool();
      expect(cpuStep(s, word, inM, reset)).toEqual(cpuStep(s, word, inM, reset));
    }
  });
});

// ---- Differential test against the specification reference, plus mutants ------------------------

type StepFn = (state: CpuState, instruction: number, inM: number, reset: boolean) => CpuStepResult;

const C_WORDS = allSpecCInstructions().map((c) => c.word);

const SAMPLE_STATES: CpuState[] = [
  state(0, 0, 0), state(1, 1, 1), state(7, 9, 100), state(0x7fff, 0xffff, 0x7fff), state(0x8000, 0x8000, 32767),
  state(0xffff, 0, 32766), state(24576, 5, 12), state(100, 0xfffe, 20000),
];
const SAMPLE_INM = [0x1234, 0xffff, 0];

/** Counts the (instruction, state, inM, reset) cases where `step` disagrees with the specification reference. */
function disagreements(step: StepFn, stride: number): number {
  let bad = 0;
  let index = 0;
  const check = (s: CpuState, word: number, inM: number, reset: boolean): void => {
    const want = refStep({ a: s.a, d: s.d, pc: s.pc }, word, () => inM, reset);
    const got = step(s, word, inM, reset);
    const isC = (word & 0x8000) !== 0;
    const same = got.a === want.next.a && got.d === want.next.d && got.pc === want.next.pc
      && got.writeM === (want.write !== undefined) && got.addressM === s.a % 32768
      && got.jumped === want.jumped && got.outM === (isC ? want.out : 0);
    if (!same) bad++;
  };
  for (let w = 0; w < C_WORDS.length; w += stride) {
    for (const s of SAMPLE_STATES) {
      for (const inM of SAMPLE_INM) {
        check(s, C_WORDS[w], inM, index++ % 4 === 0);
      }
    }
  }
  for (const value of [0, 1, 21, 16384, 24576, 32767]) {
    for (const s of SAMPLE_STATES) check(s, value, 0x1234, index++ % 3 === 0);
  }
  return bad;
}

describe("cpuStep against the specification reference interpreter", () => {
  it("agrees on all 1792 valid C-instructions x 8 states x 3 inM values (with reset on some), and on A-instructions", () => {
    expect(C_WORDS).toHaveLength(1792);
    expect(disagreements(cpuStep, 1)).toBe(0);
  });

  it("agrees with the reference on 3000 random valid words from random states", () => {
    const rng = createRng(1717);
    for (let i = 0; i < 3000; i++) {
      const word = rng.bool() ? C_WORDS[rng.int(0, C_WORDS.length - 1)] : rng.int(0, 32767);
      const s = state(rng.word(), rng.word(), rng.int(0, 32767));
      const inM = rng.word();
      const reset = rng.int(0, 9) === 0;
      const want = refStep({ ...s }, word, () => inM, reset);
      const got = cpuStep(s, word, inM, reset);
      expect([got.a, got.d, got.pc, got.writeM, got.jumped]).toEqual([want.next.a, want.next.d, want.next.pc, want.write !== undefined, want.jumped]);
      if (want.write !== undefined) {
        expect(got.outM).toBe(want.write.value);
        expect(got.addressM).toBe(want.write.address);
      }
    }
  });

  it("the reference itself decodes words the way the layout says (sanity check of the oracle)", () => {
    expect(refDecode(0b1110101010000111)).toEqual({ kind: "C", comp: "0", dest: "", jump: "JMP" });
    expect(refDecode(0b1111110010101000)).toEqual({ kind: "C", comp: "M-1", dest: "AM", jump: "" });
    expect(refDecode(21)).toEqual({ kind: "A", value: 21 });
    expect(refDecode(0x8000)).toEqual({ kind: "invalid" });
  });

  const mutants: Array<[string, StepFn]> = [
    ["takes the jump target from the NEW A", (s, w, m, r) => {
      const res = cpuStep(s, w, m, r);
      return res.jumped ? { ...res, pc: res.a & 0x7fff } : res;
    }],
    ["writes memory at the NEW A", (s, w, m, r) => {
      const res = cpuStep(s, w, m, r);
      return res.writeM ? { ...res, addressM: res.a & 0x7fff } : res;
    }],
    ["never jumps", (s, w, m, r) => {
      const res = cpuStep(s, w, m, r);
      return res.jumped ? { ...res, jumped: false, pc: (s.pc + 1) & 0x7fff } : res;
    }],
    ["treats JGT as true for zero as well", (s, w, m, r) => {
      const res = cpuStep(s, w, m, r);
      if ((w & 0x8000) !== 0 && (w & 7) === 1 && res.zr === 1 && !r) return { ...res, jumped: true, pc: s.a & 0x7fff };
      return res;
    }],
    ["ignores reset", (s, w, m) => cpuStep(s, w, m, false)],
    ["does not advance the pc after an A-instruction", (s, w, m, r) => {
      const res = cpuStep(s, w, m, r);
      return (w & 0x8000) === 0 && !r ? { ...res, pc: s.pc & 0x7fff } : res;
    }],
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

  for (const [name, mutant] of mutants) {
    it(`catches a mutant that ${name}`, () => {
      expect(disagreements(mutant, 3)).toBeGreaterThan(0);
    });
  }
});
