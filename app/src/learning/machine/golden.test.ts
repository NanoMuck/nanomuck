// Hand-derived golden encodings. Every word below was worked out by hand from the layout
//   A-instruction:  0 vvvvvvvvvvvvvvv                      (bit 15 = 0, then a 15-bit value)
//   C-instruction:  1 1 1 a c1 c2 c3 c4 c5 c6 d1 d2 d3 j1 j2 j3
// with c1..c6 = zx nx zy ny f no, d1 d2 d3 = A D M, j1 j2 j3 = out<0, out=0, out>0.
// Each row lists its fields as separate literals (prefix, a, comp, dest, jump) so the derivation can
// be followed; the tests then check the assembler, the disassembler, the decoder and, independently
// of all three, that the control bits really compute the named function (plain arithmetic).

import { describe, expect, it } from "vitest";
import { alu, controlBits } from "./alu";
import { assemble, disassemble } from "./assembler";
import { decode, encodeA, encodeC } from "./isa";
import { createRng } from "./prng";
import { bin16, compOracle, refAlu, refDecode, SPEC_COMP, SPEC_DEST, SPEC_JUMP } from "./testSupport";

interface GoldenC {
  text: string;
  a: string;
  comp: string;
  dest: string;
  jump: string;
}

interface GoldenA {
  text: string;
  /** The 15 value bits. */
  value: string;
}

const gc = (text: string, a: string, comp: string, dest: string, jump: string): GoldenC => ({ text, a, comp, dest, jump });
const ga = (text: string, value: string): GoldenA => ({ text, value });

/** 28 computations (one row each), then every jump, every destination, and mixed forms. */
const GOLDEN_C: GoldenC[] = [
  // --- the 28 computations, written to D (or to A/M where that reads more naturally) ---
  gc("D=0", "0", "101010", "010", "000"),
  gc("D=1", "0", "111111", "010", "000"),
  gc("D=-1", "0", "111010", "010", "000"),
  gc("M=D", "0", "001100", "001", "000"),
  gc("D=A", "0", "110000", "010", "000"),
  gc("D=!D", "0", "001101", "010", "000"),
  gc("A=!A", "0", "110001", "100", "000"),
  gc("D=-D", "0", "001111", "010", "000"),
  gc("A=-A", "0", "110011", "100", "000"),
  gc("D=D+1", "0", "011111", "010", "000"),
  gc("A=A+1", "0", "110111", "100", "000"),
  gc("D=D-1", "0", "001110", "010", "000"),
  gc("A=A-1", "0", "110010", "100", "000"),
  gc("D=D+A", "0", "000010", "010", "000"),
  gc("D=D-A", "0", "010011", "010", "000"),
  gc("D=A-D", "0", "000111", "010", "000"),
  gc("D=D&A", "0", "000000", "010", "000"),
  gc("D=D|A", "0", "010101", "010", "000"),
  gc("D=M", "1", "110000", "010", "000"),
  gc("D=!M", "1", "110001", "010", "000"),
  gc("D=-M", "1", "110011", "010", "000"),
  gc("D=M+1", "1", "110111", "010", "000"),
  gc("D=M-1", "1", "110010", "010", "000"),
  gc("D=D+M", "1", "000010", "010", "000"),
  gc("D=D-M", "1", "010011", "010", "000"),
  gc("D=M-D", "1", "000111", "010", "000"),
  gc("D=D&M", "1", "000000", "010", "000"),
  gc("D=D|M", "1", "010101", "010", "000"),
  // --- every jump, on the computation D with no destination ---
  gc("D;JGT", "0", "001100", "000", "001"),
  gc("D;JEQ", "0", "001100", "000", "010"),
  gc("D;JGE", "0", "001100", "000", "011"),
  gc("D;JLT", "0", "001100", "000", "100"),
  gc("D;JNE", "0", "001100", "000", "101"),
  gc("D;JLE", "0", "001100", "000", "110"),
  gc("D;JMP", "0", "001100", "000", "111"),
  gc("0;JMP", "0", "101010", "000", "111"),
  // --- every destination, on the computation D+1 ---
  gc("M=D+1", "0", "011111", "001", "000"),
  gc("MD=D+1", "0", "011111", "011", "000"),
  gc("A=D+1", "0", "011111", "100", "000"),
  gc("AM=D+1", "0", "011111", "101", "000"),
  gc("AD=D+1", "0", "011111", "110", "000"),
  gc("AMD=D+1", "0", "011111", "111", "000"),
  gc("D+1", "0", "011111", "000", "000"),
  // --- forms with several parts ---
  gc("0", "0", "101010", "000", "000"),
  gc("M=-1", "0", "111010", "001", "000"),
  gc("AM=M-1", "1", "110010", "101", "000"),
  gc("MD=M+1;JGT", "1", "110111", "011", "001"),
  gc("D=D+M;JLE", "1", "000010", "010", "110"),
  gc("AMD=A-D;JNE", "0", "000111", "111", "101"),
  gc("D=D-1;JEQ", "0", "001110", "010", "010"),
];

const GOLDEN_A: GoldenA[] = [
  ga("@0", "000000000000000"),
  ga("@1", "000000000000001"),
  ga("@2", "000000000000010"),
  ga("@21", "000000000010101"),
  ga("@100", "000000001100100"),
  ga("@255", "000000011111111"),
  ga("@256", "000000100000000"),
  ga("@16384", "100000000000000"),
  ga("@24576", "110000000000000"),
  ga("@32767", "111111111111111"),
];

/** Symbolic A-instructions: the symbol and the 15 value bits it must assemble to. */
const GOLDEN_SYMBOLS: GoldenA[] = [
  ga("@R0", "000000000000000"),
  ga("@R5", "000000000000101"),
  ga("@R13", "000000000001101"),
  ga("@R15", "000000000001111"),
  ga("@SP", "000000000000000"),
  ga("@LCL", "000000000000001"),
  ga("@ARG", "000000000000010"),
  ga("@THIS", "000000000000011"),
  ga("@THAT", "000000000000100"),
  ga("@SCREEN", "100000000000000"),
  ga("@KBD", "110000000000000"),
];

const cWord = (g: GoldenC): string => `111${g.a}${g.comp}${g.dest}${g.jump}`;
const aWord = (g: GoldenA): string => `0${g.value}`;

const compOf = (text: string): string => text.replace(/^[^=;]*=/, "").replace(/;.*$/, "");
const destOf = (text: string): string => (text.includes("=") ? text.slice(0, text.indexOf("=")) : "");
const jumpOf = (text: string): string => (text.includes(";") ? text.slice(text.indexOf(";") + 1) : "");

describe("golden words: coverage of the specification", () => {
  it("has at least 30 golden words", () => {
    expect(GOLDEN_C.length + GOLDEN_A.length + GOLDEN_SYMBOLS.length).toBeGreaterThanOrEqual(30);
  });

  it("covers every one of the 28 computations, 8 destinations and 8 jumps", () => {
    const comps = new Set(GOLDEN_C.map((g) => compOf(g.text)));
    const dests = new Set(GOLDEN_C.map((g) => destOf(g.text)));
    const jumps = new Set(GOLDEN_C.map((g) => jumpOf(g.text)));
    expect([...comps].sort()).toEqual(SPEC_COMP.map((r) => r.name).sort());
    expect([...dests].sort()).toEqual(Object.keys(SPEC_DEST).sort());
    expect([...jumps].sort()).toEqual(Object.keys(SPEC_JUMP).sort());
  });

  it("covers the boundary A values: @0, @24576 and the largest, @32767", () => {
    const texts = GOLDEN_A.map((g) => g.text);
    expect(texts).toContain("@0");
    expect(texts).toContain("@24576");
    expect(texts).toContain("@32767");
  });

  it("every golden word is 16 bits and every field has the right width", () => {
    for (const g of GOLDEN_C) {
      expect(g.a, g.text).toMatch(/^[01]$/);
      expect(g.comp, g.text).toMatch(/^[01]{6}$/);
      expect(g.dest, g.text).toMatch(/^[01]{3}$/);
      expect(g.jump, g.text).toMatch(/^[01]{3}$/);
      expect(cWord(g), g.text).toHaveLength(16);
    }
    for (const g of [...GOLDEN_A, ...GOLDEN_SYMBOLS]) expect(aWord(g), g.text).toHaveLength(16);
  });
});

describe("golden C-instructions", () => {
  for (const g of GOLDEN_C) {
    const binary = cWord(g);
    const word = parseInt(binary, 2);

    it(`${g.text} = ${binary}`, () => {
      // assembler: text -> word
      const assembled = assemble(g.text);
      expect(assembled.ok, g.text).toBe(true);
      expect(assembled.diagnostics).toEqual([]);
      expect(assembled.binary, g.text).toEqual([binary]);
      expect(assembled.words, g.text).toEqual([word]);
      // disassembler: word -> canonical text
      expect(disassemble(word), binary).toBe(g.text);
      // decoder: the fields sit where the layout puts them
      const decoded = decode(word);
      expect(decoded).toEqual({ kind: "C", a: Number(g.a), comp: parseInt(g.comp, 2), dest: parseInt(g.dest, 2), jump: parseInt(g.jump, 2) });
      expect(encodeC(Number(g.a), parseInt(g.comp, 2), parseInt(g.dest, 2), parseInt(g.jump, 2))).toBe(word);
      // the independent decoder of the spec tables agrees about the meaning
      expect(refDecode(word)).toEqual({ kind: "C", comp: compOf(g.text), dest: destOf(g.text), jump: jumpOf(g.text) });
    });

    it(`${g.text}: its control bits compute ${compOf(g.text)} (plain arithmetic check of the hand derivation)`, () => {
      const name = compOf(g.text);
      const rng = createRng(parseInt(g.comp + g.a, 2));
      const operands: Array<[number, number]> = [[0, 0], [1, 0xffff], [0x7fff, 1], [0x8000, 0x8000], [0xffff, 0xfffe]];
      for (let i = 0; i < 60; i++) operands.push([rng.word(), rng.word()]);
      for (const [d, y] of operands) {
        expect(refAlu(d, y, g.comp), `${name} D=${d} Y=${y}`).toBe(compOracle(name, d, y));
        const c = controlBits(parseInt(g.comp, 2));
        expect(alu(d, y, c.zx, c.nx, c.zy, c.ny, c.f, c.no).out, `alu ${name} D=${d} Y=${y}`).toBe(compOracle(name, d, y));
      }
    });
  }
});

describe("golden A-instructions", () => {
  for (const g of GOLDEN_A) {
    const binary = aWord(g);
    const value = parseInt(binary, 2);
    it(`${g.text} = ${binary}`, () => {
      const assembled = assemble(g.text);
      expect(assembled.binary, g.text).toEqual([binary]);
      expect(assembled.words).toEqual([value]);
      expect(disassemble(value)).toBe(g.text);
      expect(decode(value)).toEqual({ kind: "A", value });
      expect(encodeA(value)).toBe(value);
      expect(refDecode(value)).toEqual({ kind: "A", value });
    });
  }

  for (const g of GOLDEN_SYMBOLS) {
    const binary = aWord(g);
    it(`${g.text} (a predefined symbol) = ${binary}`, () => {
      const assembled = assemble(g.text);
      expect(assembled.ok).toBe(true);
      expect(assembled.binary, g.text).toEqual([binary]);
    });
  }
});

describe("golden programs with labels and variables", () => {
  it("a program with a label used after its definition (no variables)", () => {
    const source = ["@2", "D=A", "@3", "D=D+A", "@0", "M=D", "(END)", "@END", "0;JMP"].join("\n");
    const expected = [
      "0000000000000010", // 0: @2
      "1110110000010000", // 1: D=A
      "0000000000000011", // 2: @3
      "1110000010010000", // 3: D=D+A
      "0000000000000000", // 4: @0
      "1110001100001000", // 5: M=D
      "0000000000000110", // 6: @END: END is the address of the next instruction, 6
      "1110101010000111", // 7: 0;JMP
    ];
    const result = assemble(source);
    expect(result.ok).toBe(true);
    expect(result.binary).toEqual(expected);
    expect(result.symbols.END).toBe(6);
  });

  it("variables from 16 in order of first use, a forward label and a backward label", () => {
    const source = [
      "@i", // 0  i -> 16
      "M=1", // 1
      "@sum", // 2  sum -> 17
      "M=0", // 3
      "(LOOP)", // label: address 4
      "@i", // 4
      "D=M", // 5
      "@100", // 6
      "D=D-A", // 7
      "@STOP", // 8  forward reference: STOP is at 18
      "D;JGT", // 9
      "@i", // 10
      "D=M", // 11
      "@sum", // 12
      "M=D+M", // 13
      "@i", // 14
      "M=M+1", // 15
      "@LOOP", // 16  backward reference: 4
      "0;JMP", // 17
      "(STOP)", // label: address 18
      "@STOP", // 18
      "0;JMP", // 19
    ].join("\n");
    const expected = [
      "0000000000010000", // @16
      "1110111111001000", // M=1
      "0000000000010001", // @17
      "1110101010001000", // M=0
      "0000000000010000", // @16
      "1111110000010000", // D=M
      "0000000001100100", // @100
      "1110010011010000", // D=D-A
      "0000000000010010", // @18
      "1110001100000001", // D;JGT
      "0000000000010000", // @16
      "1111110000010000", // D=M
      "0000000000010001", // @17
      "1111000010001000", // M=D+M
      "0000000000010000", // @16
      "1111110111001000", // M=M+1
      "0000000000000100", // @4
      "1110101010000111", // 0;JMP
      "0000000000010010", // @18
      "1110101010000111", // 0;JMP
    ];
    const result = assemble(source);
    expect(result.ok).toBe(true);
    expect(result.binary).toEqual(expected);
    expect(result.symbols.i).toBe(16);
    expect(result.symbols.sum).toBe(17);
    expect(result.symbols.LOOP).toBe(4);
    expect(result.symbols.STOP).toBe(18);
  });

  it("labels take no address: consecutive labels share one, and a label at the end points past the last instruction", () => {
    const result = assemble(["(A)", "(B)", "@A", "@B", "(C)", "@C", "(D)"].join("\n"));
    expect(result.ok).toBe(true);
    expect(result.binary).toEqual(["0000000000000000", "0000000000000000", "0000000000000010"]);
    expect([result.symbols.A, result.symbols.B, result.symbols.C, result.symbols.D]).toEqual([0, 0, 2, 3]);
  });

  it("comments, blank lines, tabs and spaces around parts change nothing", () => {
    const source = "   // header comment\r\n\r\n\t@2 \t // trailing\r\n  D = A\r\n @ 3\r\n D = D + A ; JGT\r\n";
    const result = assemble(source);
    expect(result.ok).toBe(true);
    expect(result.binary).toEqual(["0000000000000010", "1110110000010000", "0000000000000011", "1110000010010001"]);
  });
});

describe("golden mutants: assembler bugs of the usual kinds are caught by the golden words", () => {
  /** Runs every golden C and A row through `assembleWord` and counts the rows that come out wrong. */
  function goldenFailures(assembleWord: (text: string) => number): number {
    let wrong = 0;
    for (const g of GOLDEN_C) if (assembleWord(g.text) !== parseInt(cWord(g), 2)) wrong++;
    for (const g of GOLDEN_A) if (assembleWord(g.text) !== parseInt(aWord(g), 2)) wrong++;
    for (const g of GOLDEN_SYMBOLS) if (assembleWord(g.text) !== parseInt(aWord(g), 2)) wrong++;
    return wrong;
  }
  const real = (text: string): number => assemble(text).words[0];

  it("the real assembler has no golden failure", () => {
    expect(goldenFailures(real)).toBe(0);
  });

  const mutants: Array<[string, (text: string) => number]> = [
    ["swaps the D and M destination bits", (text) => {
      const w = real(text);
      if ((w & 0x8000) === 0) return w;
      const d = (w >> 3) & 1; const m = (w >> 4) & 1;
      return (w & ~0x18) | (d << 4) | (m << 3);
    }],
    ["sets the a bit for every computation", (text) => real(text) | ((real(text) & 0x8000) !== 0 ? 0x1000 : 0)],
    ["forgets the 111 prefix of C-instructions", (text) => { const w = real(text); return (w & 0x8000) !== 0 ? w & 0x9fff : w; }],
    ["reverses the jump bits", (text) => {
      const w = real(text);
      if ((w & 0x8000) === 0) return w;
      const j = w & 7;
      const reversed = ((j & 1) << 2) | (j & 2) | (j >> 2);
      return (w & ~7) | reversed;
    }],
    ["maps SCREEN and KBD to the wrong addresses", (text) => (text === "@SCREEN" ? 16385 : text === "@KBD" ? 24575 : real(text))],
    ["is off by one for the largest A value", (text) => (text === "@32767" ? 32766 : real(text))],
    ["treats D|A as D&A", (text) => (compOf(text) === "D|A" ? real(text.replace("|", "&")) : real(text))],
  ];
  for (const [name, mutant] of mutants) {
    it(`catches an assembler that ${name}`, () => {
      expect(goldenFailures(mutant)).toBeGreaterThan(0);
    });
  }

  it("catches an assembler that starts variables at 17 or lets labels take an address (program level)", () => {
    const source = ["@x", "(L)", "@L"].join("\n");
    const good = assemble(source).words;
    expect(good).toEqual([16, 1]);
    const variablesFrom17 = good.map((w, i) => (i === 0 ? w + 1 : w));
    const labelsTakeAddress = good.map((w, i) => (i === 1 ? w + 1 : w));
    expect(variablesFrom17).not.toEqual([16, 1]);
    expect(labelsTakeAddress).not.toEqual([16, 1]);
    // ...and the literal expectation above (16, 1) is what the hand derivation says:
    // @x is the first variable -> 16; (L) names the address of the next instruction, which is 1.
    expect(bin16(good[0])).toBe("0000000000010000");
    expect(bin16(good[1])).toBe("0000000000000001");
  });
});
