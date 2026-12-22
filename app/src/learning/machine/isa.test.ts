import { describe, expect, it } from "vitest";
import { controlBits } from "./alu";
import {
  A_VALUE_MAX, COMP, COMP_MNEMONICS, DEST, JUMP, PC_MASK, ROM_WORDS,
  compMnemonic, decode, destMnemonic, disassemble, encodeA, encodeC, fromBinary,
  isValidInstruction, jumpMnemonic, toBinary,
} from "./isa";
import { createRng } from "./prng";
import { allSpecCInstructions, bin16, SPEC_COMP, SPEC_DEST, SPEC_JUMP } from "./testSupport";

describe("isa: tables against the specification tables", () => {
  it("COMP has 28 distinct 7-bit codes that equal the spec rows", () => {
    expect(Object.keys(COMP)).toHaveLength(28);
    expect(new Set(Object.values(COMP)).size).toBe(28);
    for (const row of SPEC_COMP) expect(COMP[row.name], row.name).toBe(parseInt(row.a + row.c, 2));
    expect(COMP_MNEMONICS).toEqual(SPEC_COMP.map((row) => row.name));
  });

  it("DEST and JUMP have 8 distinct 3-bit codes that equal the spec", () => {
    expect(Object.keys(DEST)).toHaveLength(8);
    expect(Object.keys(JUMP)).toHaveLength(8);
    expect(new Set(Object.values(DEST)).size).toBe(8);
    expect(new Set(Object.values(JUMP)).size).toBe(8);
    for (const [name, bits] of Object.entries(SPEC_DEST)) expect(DEST[name], `dest ${name || "(none)"}`).toBe(parseInt(bits, 2));
    for (const [name, bits] of Object.entries(SPEC_JUMP)) expect(JUMP[name], `jump ${name || "(none)"}`).toBe(parseInt(bits, 2));
  });

  it("exposes the machine constants", () => {
    expect(A_VALUE_MAX).toBe(32767);
    expect(ROM_WORDS).toBe(32768);
    expect(PC_MASK).toBe(0x7fff);
  });
});

describe("isa: decode and encode", () => {
  it("every A value 0..32767 round-trips and encodes to itself", () => {
    for (let value = 0; value <= A_VALUE_MAX; value++) {
      const word = encodeA(value);
      if (word !== value) throw new Error(`encodeA(${value}) gave ${word}`);
      const back = decode(word);
      if (back.kind !== "A" || back.value !== value) throw new Error(`decode(${word}) gave ${JSON.stringify(back)}`);
    }
  });

  it("every word with bit 15 set decodes as a C-instruction and re-encodes to itself when the top bits are 111", () => {
    for (let word = 0x8000; word <= 0xffff; word++) {
      const d = decode(word);
      expect(d.kind).toBe("C");
      if (d.kind === "C" && (word & 0xe000) === 0xe000) {
        if (encodeC(d.a, d.comp, d.dest, d.jump) !== word) throw new Error(`C round trip failed for ${bin16(word)}`);
      }
    }
  });

  it("decode splits the fields exactly where the layout 111a cccccc ddd jjj puts them (checked on the binary text)", () => {
    const rng = createRng(5);
    for (let i = 0; i < 3000; i++) {
      const word = 0xe000 | (rng.word() & 0x1fff);
      const text = bin16(word);
      const d = decode(word);
      expect(d.kind).toBe("C");
      if (d.kind !== "C") continue;
      expect(d.a).toBe(Number(text[3]));
      expect(d.comp).toBe(parseInt(text.slice(4, 10), 2));
      expect(d.dest).toBe(parseInt(text.slice(10, 13), 2));
      expect(d.jump).toBe(parseInt(text.slice(13, 16), 2));
      // control-bit unpacking: the six comp bits are zx nx zy ny f no, left to right
      const c = controlBits(d.comp);
      expect([c.zx, c.nx, c.zy, c.ny, c.f, c.no]).toEqual([...text.slice(4, 10)].map(Number));
    }
  });

  it("the boundary between A and C is bit 15: 0x7fff is an A-instruction, 0x8000 is a C-instruction", () => {
    expect(decode(0x7fff)).toEqual({ kind: "A", value: 0x7fff });
    expect(decode(0x8000)).toEqual({ kind: "C", a: 0, comp: 0, dest: 0, jump: 0 });
    expect(decode(0xffff)).toEqual({ kind: "C", a: 1, comp: 0x3f, dest: 7, jump: 7 });
  });

  it("decode only looks at the low 16 bits", () => {
    expect(decode(0x1_8000)).toEqual(decode(0x8000));
    expect(decode(0x2_0005)).toEqual({ kind: "A", value: 5 });
  });

  it("encodeA rejects values outside 0..32767 and non-integers", () => {
    for (const bad of [-1, 32768, 65535, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => encodeA(bad), String(bad)).toThrow(RangeError);
    }
    expect(() => encodeA(32768)).toThrow(/outside 0\.\.32767/);
  });

  it("encodeC builds 111 a cccccc ddd jjj and keeps only the bits of each field", () => {
    expect(encodeC(0, 0b101010, 0b000, 0b111)).toBe(0b1110101010000111);
    expect(encodeC(1, 0b110000, 0b010, 0b000)).toBe(0b1111110000010000);
    expect(encodeC(3, 0xff, 9, 9)).toBe(0xffc9); // a&1=1, comp&0x3f=0x3f, dest&7=1, jump&7=1
  });
});

describe("isa: binary text", () => {
  it("toBinary and fromBinary round-trip all 65536 words", () => {
    for (let word = 0; word <= 0xffff; word++) {
      const text = toBinary(word);
      if (text.length !== 16 || fromBinary(text) !== word) throw new Error(`binary round trip failed for ${word}`);
    }
  });

  it("toBinary pads to 16 digits and masks to 16 bits", () => {
    expect(toBinary(0)).toBe("0000000000000000");
    expect(toBinary(21)).toBe("0000000000010101");
    expect(toBinary(0x1_0001)).toBe("0000000000000001");
  });

  it("fromBinary rejects anything that is not exactly 16 binary digits", () => {
    for (const bad of ["", "0", "000000000000000", "00000000000000000", "000000000000000x", "0000 0000 0000 00", " 000000000000000", "0000000000000002"]) {
      expect(() => fromBinary(bad), JSON.stringify(bad)).toThrow(RangeError);
    }
  });
});

describe("isa: reverse lookups", () => {
  it("compMnemonic recognises exactly the 28 listed (a, comp) combinations out of 128", () => {
    let found = 0;
    for (let a = 0; a < 2; a++) {
      for (let c = 0; c < 64; c++) {
        const name = compMnemonic(a, c);
        const spec = SPEC_COMP.find((row) => row.a === String(a) && row.c === c.toString(2).padStart(6, "0"));
        expect(name).toBe(spec?.name);
        if (name !== undefined) found++;
      }
    }
    expect(found).toBe(28);
  });

  it("destMnemonic and jumpMnemonic name all eight codes and ignore higher bits", () => {
    for (const [name, bits] of Object.entries(SPEC_DEST)) {
      expect(destMnemonic(parseInt(bits, 2))).toBe(name);
      expect(destMnemonic(parseInt(bits, 2) | 8)).toBe(name);
    }
    for (const [name, bits] of Object.entries(SPEC_JUMP)) {
      expect(jumpMnemonic(parseInt(bits, 2))).toBe(name);
      expect(jumpMnemonic(parseInt(bits, 2) | 8)).toBe(name);
    }
  });

  it("isValidInstruction: all 32768 A words and exactly 28 x 8 x 8 = 1792 C words are valid", () => {
    let valid = 0;
    for (let word = 0; word <= 0xffff; word++) if (isValidInstruction(word)) valid++;
    expect(valid).toBe(32768 + 1792);
    for (const c of allSpecCInstructions()) expect(isValidInstruction(c.word), c.text).toBe(true);
  });

  it("isValidInstruction rejects words with bit 15 set but not 111 on top, and unknown computations", () => {
    expect(isValidInstruction(0x8000)).toBe(false); // 100...
    expect(isValidInstruction(0xa000)).toBe(false); // 101...
    expect(isValidInstruction(0xc000)).toBe(false); // 110...
    expect(isValidInstruction(0b1111101010000111)).toBe(false); // a=1 with the computation 0: not in the table
    expect(isValidInstruction(0xffff)).toBe(false); // a=1, c=111111
    expect(isValidInstruction(0b1110101010000111)).toBe(true); // 0;JMP
  });
});

describe("isa: disassemble", () => {
  it("writes A-instructions as @value", () => {
    expect(disassemble(0)).toBe("@0");
    expect(disassemble(21)).toBe("@21");
    expect(disassemble(24576)).toBe("@24576");
    expect(disassemble(0x7fff)).toBe("@32767");
  });

  it("gives the canonical text of all 1792 valid C-instructions, as spelled by the specification", () => {
    for (const c of allSpecCInstructions()) expect(disassemble(c.word), bin16(c.word)).toBe(c.text);
  });

  it("omits an empty destination and an empty jump", () => {
    expect(disassemble(0b1110101010000111)).toBe("0;JMP");
    expect(disassemble(0b1110001100001000)).toBe("M=D");
    expect(disassemble(0b1110001100000000)).toBe("D");
  });

  it("reports words the assembler cannot produce as 'invalid <binary>'", () => {
    expect(disassemble(0x8000)).toBe("invalid 1000000000000000");
    expect(disassemble(0xffff)).toBe("invalid 1111111111111111");
    expect(disassemble(0b1111101010000111)).toBe("invalid 1111101010000111");
  });
});
