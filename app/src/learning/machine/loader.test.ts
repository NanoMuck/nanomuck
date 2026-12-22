import { describe, expect, it } from "vitest";
import { assemble } from "./assembler";
import { HackComputer } from "./cpu";
import { parseHack, toHackText } from "./loader";
import { createRng } from "./prng";

describe("parseHack", () => {
  it("reads 16-character binary lines in order", () => {
    const result = parseHack("0000000000000010\n1110110000010000\n");
    expect(result).toEqual({ ok: true, words: [2, 0b1110110000010000], diagnostics: [] });
  });

  it("ignores blank lines, trims spaces and tabs, and accepts CRLF, CR and a missing final newline", () => {
    const expected = [2, 3, 4];
    expect(parseHack("0000000000000010\r\n\r\n  0000000000000011\t\r\n0000000000000100").words).toEqual(expected);
    expect(parseHack("0000000000000010\r0000000000000011\r0000000000000100\r").words).toEqual(expected);
    expect(parseHack("\n\n0000000000000010\n\n\n0000000000000011\n   \n0000000000000100\n\n").words).toEqual(expected);
  });

  it("an empty text is an empty, valid program", () => {
    for (const text of ["", "\n", "  \n\t\n"]) expect(parseHack(text)).toEqual({ ok: true, words: [], diagnostics: [] });
  });

  it("accepts a byte order mark before the first word", () => {
    expect(parseHack("﻿0000000000000001\n").words).toEqual([1]);
  });

  it("parses every possible word value", () => {
    for (const base of [0, 32768]) {
      const text = Array.from({ length: 32768 }, (_, i) => (base + i).toString(2).padStart(16, "0")).join("\n");
      const result = parseHack(text);
      expect(result.ok).toBe(true);
      for (let i = 0; i < 32768; i++) if (result.words[i] !== base + i) throw new Error(`word ${i} of the block at ${base} is ${result.words[i]}`);
    }
  });
});

describe("parseHack errors name the line, the column and what to do", () => {
  it("a line with too few digits", () => {
    const result = parseHack("0000000000000010\n000000000000001\n");
    expect(result.ok).toBe(false);
    expect(result.words).toEqual([]);
    expect(result.diagnostics).toEqual([{
      severity: "error", line: 2, column: 1,
      message: "Line 2 has 15 binary digits; a Hack word has exactly 16.",
      hint: "Pad the word with leading zeros so that it has 16 digits.",
    }]);
  });

  it("a line with too many digits", () => {
    const result = parseHack("00000000000000101\n");
    expect(result.diagnostics[0]).toMatchObject({ line: 1, column: 1, message: "Line 1 has 17 binary digits; a Hack word has exactly 16." });
    expect(result.diagnostics[0].hint).toMatch(/Remove the extra digits/);
  });

  it("a digit other than 0 or 1, with the column counted from the start of the line", () => {
    const result = parseHack("  000000000000000x");
    expect(result.diagnostics[0]).toMatchObject({ severity: "error", line: 1, column: 18 });
    expect(result.diagnostics[0].message).toBe('Line 1 ("000000000000000x") is not a 16-digit binary word: found "x" at column 18; only 0 and 1 are allowed.');
    expect(parseHack("0000000000000002").diagnostics[0].column).toBe(16);
  });

  it("assembly source gets a hint to assemble it first", () => {
    for (const line of ["@2", "D=A", "(LOOP)", "D;JGT", "0;JMP"]) {
      const result = parseHack(line);
      expect(result.ok, line).toBe(false);
      expect(result.diagnostics[0].hint, line).toBe("This looks like assembly source. A .hack file holds the assembled words; run the assembler first.");
    }
  });

  it("comments, decimal and hexadecimal numbers get their own hints", () => {
    expect(parseHack("// comment").diagnostics[0].hint).toMatch(/no comments/);
    expect(parseHack("12").diagnostics[0].hint).toMatch(/not as a decimal or hexadecimal number/);
    expect(parseHack("0x10").diagnostics[0].hint).toMatch(/not as a decimal or hexadecimal number/);
    expect(parseHack("0000 0000 0000 0000").diagnostics[0]).toMatchObject({ column: 5 });
  });

  it("reports every bad line, in order, and none of the good ones", () => {
    const result = parseHack("0000000000000001\nbad\n0000000000000010\n111\n");
    expect(result.diagnostics.map((d) => d.line)).toEqual([2, 4]);
    expect(result.words).toEqual([]);
  });

  it("long garbage is shown shortened in the message", () => {
    const result = parseHack(`${"x".repeat(100)}`);
    expect(result.diagnostics[0].message).toBe(`Line 1 ("${"x".repeat(24)}...") is not a 16-digit binary word: found "x" at column 1; only 0 and 1 are allowed.`);
  });

  it("32768 words fit; the 32769th is an error on its own line", () => {
    const fits = parseHack(Array.from({ length: 32768 }, () => "0000000000000000").join("\n"));
    expect(fits.ok).toBe(true);
    expect(fits.words).toHaveLength(32768);
    const tooLong = parseHack(`${"0000000000000000\n".repeat(32769)}`);
    expect(tooLong.ok).toBe(false);
    expect(tooLong.words).toEqual([]);
    expect(tooLong.diagnostics).toHaveLength(1);
    expect(tooLong.diagnostics[0]).toMatchObject({ line: 32769, message: "Line 32769 is word 32769, but the ROM holds only 32768 words." });
  });

  it("stops listing after 100 problems and says so", () => {
    const result = parseHack("x\n".repeat(150));
    expect(result.ok).toBe(false);
    expect(result.diagnostics).toHaveLength(101);
    expect(result.diagnostics[100]).toMatchObject({ severity: "warning", line: 0 });
    expect(result.diagnostics[100].message).toMatch(/More than 100 problems/);
  });

  it("never throws on 300 seeded random texts, and ok means no error", () => {
    const rng = createRng(77);
    const alphabet = ["0", "1", "0", "1", "0", "1", "2", " ", "\t", "\n", "\r", "@", "x", "/", "é"];
    for (let i = 0; i < 300; i++) {
      let text = "";
      const n = rng.int(0, 120);
      for (let j = 0; j < n; j++) text += rng.pick(alphabet);
      const result = parseHack(text);
      expect(result.ok, JSON.stringify(text)).toBe(!result.diagnostics.some((d) => d.severity === "error"));
      if (!result.ok) expect(result.words).toEqual([]);
    }
  });
});

describe("toHackText", () => {
  it("writes one 16-digit line per word, each ending in a newline", () => {
    expect(toHackText([2, 0b1110110000010000, 0, 0xffff])).toBe("0000000000000010\n1110110000010000\n0000000000000000\n1111111111111111\n");
  });

  it("an empty program is an empty text; typed arrays work", () => {
    expect(toHackText([])).toBe("");
    expect(toHackText(new Uint16Array([5, 6]))).toBe("0000000000000101\n0000000000000110\n");
  });

  it("rejects a value that is not a 16-bit word", () => {
    for (const bad of [-1, 65536, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => toHackText([1, bad]), String(bad)).toThrow(RangeError);
    }
    expect(() => toHackText([1, 70000])).toThrow(/Word 1 is 70000/);
  });

  it("round-trips through parseHack for 200 seeded random programs", () => {
    const rng = createRng(2025);
    for (let i = 0; i < 200; i++) {
      const words = Array.from({ length: rng.int(0, 100) }, () => rng.word());
      const parsed = parseHack(toHackText(words));
      expect(parsed.ok).toBe(true);
      expect(parsed.words).toEqual(words);
    }
  });
});

describe("assembler -> .hack text -> loader -> emulator", () => {
  it("a program survives being written as .hack text and read back, and then runs", () => {
    const assembled = assemble("@5\nD=A\n@6\nD=D+A\n@0\nM=D\n(END)\n@END\n0;JMP");
    expect(assembled.ok).toBe(true);
    const text = toHackText(assembled.words);
    expect(text.split("\n").slice(0, -1)).toEqual(assembled.binary);
    const parsed = parseHack(text);
    expect(parsed.words).toEqual(assembled.words);
    const computer = new HackComputer(parsed.words);
    expect(computer.run(100).reason).toBe("halted");
    expect(computer.ram[0]).toBe(11);
  });
});
