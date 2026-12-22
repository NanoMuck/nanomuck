import { describe, expect, it } from "vitest";
import { assemble, disassemble, FIRST_VARIABLE_ADDRESS, PREDEFINED_SYMBOLS } from "./assembler";
import { createRng, type Rng } from "./prng";
import { allSpecCInstructions, SPEC_DEST } from "./testSupport";

const errorsOf = (source: string) => assemble(source).diagnostics.filter((d) => d.severity === "error");
const warningsOf = (source: string) => assemble(source).diagnostics.filter((d) => d.severity === "warning");

describe("assemble: result shape", () => {
  it("returns ok, words, binary, symbols, symbolTable, listing and diagnostics", () => {
    const result = assemble("@2\nD=A\n(END)\n@END\n0;JMP");
    expect(result.ok).toBe(true);
    expect(result.words).toEqual([2, 0b1110110000010000, 2, 0b1110101010000111]);
    expect(result.binary).toEqual(["0000000000000010", "1110110000010000", "0000000000000010", "1110101010000111"]);
    expect(result.diagnostics).toEqual([]);
    expect(result.listing).toEqual([
      { line: 1, address: 0, text: "@2", word: 2 },
      { line: 2, address: 1, text: "D=A", word: 0b1110110000010000 },
      { line: 4, address: 2, text: "@END", word: 2 },
      { line: 5, address: 3, text: "0;JMP", word: 0b1110101010000111 },
    ]);
  });

  it("an empty program and a program of only comments assemble to nothing", () => {
    for (const source of ["", "\n\n", "// nothing here\n   // or here\n"]) {
      const result = assemble(source);
      expect(result.ok, JSON.stringify(source)).toBe(true);
      expect(result.words).toEqual([]);
      expect(result.binary).toEqual([]);
      expect(result.listing).toEqual([]);
    }
  });

  it("listing text is the instruction as written, without comment or outer spaces, and line numbers count every line", () => {
    const result = assemble("// c\n\n  @7   // seven\n\t D = D + 1 ; JGT \n");
    expect(result.listing).toEqual([
      { line: 3, address: 0, text: "@7", word: 7 },
      { line: 4, address: 1, text: "D = D + 1 ; JGT", word: 0b1110011111010001 },
    ]);
  });
});

describe("assemble: lexical freedom", () => {
  it("accepts LF, CRLF and CR line endings with the same result", () => {
    const lf = assemble("@1\n@2\n@3");
    expect(assemble("@1\r\n@2\r\n@3").words).toEqual(lf.words);
    expect(assemble("@1\r@2\r@3").words).toEqual(lf.words);
    expect(assemble("@1\r\n@2\r\n@3").listing.map((l) => l.line)).toEqual([1, 2, 3]);
    expect(assemble("@1\r@2\r@3").listing.map((l) => l.line)).toEqual([1, 2, 3]);
  });

  it("allows spaces and tabs between tokens of a C-instruction, after @ and inside parentheses", () => {
    const base = assemble("D=D+M;JGT\n@5\n(L)\n@L").words;
    expect(assemble("  D = D + M ; JGT\n@ 5\n( L )\n@  L").words).toEqual(base);
    expect(assemble("\tD\t=\tD\t+\tM\t;\tJGT\n@\t5\n(\tL\t)\n@L").words).toEqual(base);
  });

  it("ignores a byte order mark and non-breaking spaces", () => {
    expect(assemble("﻿@1").words).toEqual([1]);
    expect(assemble("D= D+1").words).toEqual(assemble("D=D+1").words);
  });

  it("treats everything after // as a comment, including code and a lone slash", () => {
    expect(assemble("@1 // @2\nD=A // D=M / 2\n// (LABEL)\n").words).toEqual([1, 0b1110110000010000]);
  });
});

describe("assemble: symbols", () => {
  it("resolves every predefined symbol", () => {
    expect(Object.keys(PREDEFINED_SYMBOLS)).toHaveLength(23);
    const expected: Record<string, number> = {
      SP: 0, LCL: 1, ARG: 2, THIS: 3, THAT: 4, SCREEN: 16384, KBD: 24576,
    };
    for (let i = 0; i <= 15; i++) expected[`R${i}`] = i;
    for (const [name, value] of Object.entries(expected)) {
      expect(assemble(`@${name}`).words, name).toEqual([value]);
      expect(PREDEFINED_SYMBOLS[name], name).toBe(value);
    }
  });

  it("lists predefined symbols, then labels, then variables in the symbol table", () => {
    const result = assemble("@v\n(L)\n@w\n@L\n@v");
    expect(result.ok).toBe(true);
    const names = result.symbolTable.map((s) => s.name);
    expect(names.slice(0, 23)).toEqual(Object.keys(PREDEFINED_SYMBOLS));
    expect(result.symbolTable.slice(23)).toEqual([
      { name: "L", value: 1, kind: "label", line: 2 },
      { name: "v", value: 16, kind: "variable", line: 1 },
      { name: "w", value: 17, kind: "variable", line: 3 },
    ]);
    expect(result.symbolTable.slice(0, 23).every((s) => s.kind === "predefined")).toBe(true);
    expect(result.symbols.SCREEN).toBe(16384);
    expect(result.symbols.L).toBe(1);
    expect(result.symbols.v).toBe(16);
  });

  it("allocates variables from address 16 in order of first use, one address per name", () => {
    const result = assemble("@a\n@b\n@a\n@c\n@b\n@d");
    expect(FIRST_VARIABLE_ADDRESS).toBe(16);
    expect(result.words).toEqual([16, 17, 16, 18, 17, 19]);
  });

  it("a name that is a label anywhere in the file is never a variable, even when used before its definition", () => {
    const result = assemble("@later\n@x\n(later)\n@x");
    expect(result.words).toEqual([2, 16, 16]);
    expect(result.symbols.later).toBe(2);
    expect(result.symbols.x).toBe(16);
  });

  it("symbols may contain . $ : _ and digits after the first character", () => {
    const result = assemble("@Foo.bar$ret:1\n@_x\n@.dot\n@$d\n@:c\n@a1");
    expect(result.ok).toBe(true);
    expect(result.words).toEqual([16, 17, 18, 19, 20, 21]);
    expect(assemble("(Sys.init$ret.0)\n@Sys.init$ret.0").words).toEqual([0]);
  });

  it("symbols are case-sensitive: r1 is a variable, R1 is the predefined symbol", () => {
    expect(assemble("@r1\n@R1\n@R1").words).toEqual([16, 1, 1]);
    expect(assemble("(a)\n@A\n@a").words).toEqual([16, 0]);
  });

  it("names that are also properties of Object.prototype work as ordinary symbols", () => {
    const result = assemble("@__proto__\n@constructor\n@toString\n@hasOwnProperty\n(valueOf)\n@valueOf");
    expect(result.ok).toBe(true);
    expect(result.words).toEqual([16, 17, 18, 19, 4]);
    expect(result.symbols.constructor).toBe(17);
    expect(result.symbols.valueOf).toBe(4);
    expect(Object.getPrototypeOf(result.symbols)).toBeNull();
  });

  it("leading zeros are fine in numbers: @0007 is 7", () => {
    expect(assemble("@0007\n@00000").words).toEqual([7, 0]);
  });
});

describe("assemble: whole instruction set", () => {
  it("assembles all 1792 valid C-instructions from their canonical text to the specification's words", () => {
    const all = allSpecCInstructions();
    expect(all).toHaveLength(1792);
    const result = assemble(all.map((c) => c.text).join("\n"));
    expect(result.ok).toBe(true);
    expect(result.diagnostics).toEqual([]);
    expect(result.words).toEqual(all.map((c) => c.word));
  });

  it("assembles every A value 0..32767, filling the ROM exactly", () => {
    const source = Array.from({ length: 32768 }, (_, i) => `@${i}`).join("\n");
    const result = assemble(source);
    expect(result.ok).toBe(true);
    expect(result.words).toHaveLength(32768);
    for (let i = 0; i < 32768; i++) if (result.words[i] !== i) throw new Error(`word ${i} is ${result.words[i]}`);
  });

  it("round trip: assemble(disassemble(word)) gives the word back for every valid instruction (one program per kind)", () => {
    const aWords = Array.from({ length: 32768 }, (_, i) => i);
    const cWords = allSpecCInstructions().map((c) => c.word);
    for (const words of [aWords, cWords]) {
      const result = assemble(words.map((w) => disassemble(w)).join("\n"));
      expect(result.ok).toBe(true);
      expect(result.diagnostics).toEqual([]);
      expect(result.words).toEqual(words);
    }
  });

  it("round trip one line at a time for 600 seeded random valid words", () => {
    const rng = createRng(606);
    const cWords = allSpecCInstructions().map((c) => c.word);
    for (let i = 0; i < 600; i++) {
      const word = rng.bool() ? rng.int(0, 32767) : cWords[rng.int(0, cWords.length - 1)];
      const result = assemble(disassemble(word));
      expect(result.words, disassemble(word)).toEqual([word]);
    }
  });

  it("assembles a full 32768-line program in well under a second and reports the speed", () => {
    const source = Array.from({ length: 32768 }, (_, i) => (i % 2 === 0 ? `@${i}` : "D=D+M;JGT")).join("\n");
    const start = performance.now();
    const result = assemble(source);
    const ms = performance.now() - start;
    expect(result.ok).toBe(true);
    console.info(`assembler speed: 32768 lines in ${ms.toFixed(1)} ms (${Math.round(32768 / ms)} lines/ms)`);
    expect(ms).toBeLessThan(3000);
  });
});

describe("assemble: commutative spellings are accepted with a warning", () => {
  const aliases: Array<[string, string]> = [
    ["A+D", "D+A"], ["M+D", "D+M"], ["A&D", "D&A"], ["M&D", "D&M"], ["A|D", "D|A"], ["M|D", "D|M"],
    ["1+D", "D+1"], ["1+A", "A+1"], ["1+M", "M+1"],
  ];
  for (const [alias, canonical] of aliases) {
    it(`D=${alias} assembles like D=${canonical}, with a warning that names both`, () => {
      const result = assemble(`D=${alias}`);
      expect(result.ok).toBe(true);
      expect(result.words).toEqual(assemble(`D=${canonical}`).words);
      expect(result.diagnostics).toHaveLength(1);
      expect(result.diagnostics[0]).toMatchObject({ severity: "warning", line: 1, column: 3 });
      expect(result.diagnostics[0].message).toBe(`\`${alias}\` was read as \`${canonical}\`.`);
      expect(result.diagnostics[0].hint).toMatch(/only accept/);
    });
  }

  it("subtraction is not commutative: M-D and D-M are different computations, neither warns", () => {
    expect(warningsOf("D=M-D\nD=D-M")).toEqual([]);
    expect(assemble("D=M-D").words).not.toEqual(assemble("D=D-M").words);
  });

  it("destination letters in another order are accepted with a warning naming the canonical spelling", () => {
    const perms: Array<[string, string]> = [
      ["DM", "MD"], ["MA", "AM"], ["DA", "AD"], ["ADM", "AMD"], ["DAM", "AMD"], ["DMA", "AMD"], ["MAD", "AMD"], ["MDA", "AMD"],
    ];
    for (const [written, canonical] of perms) {
      const result = assemble(`${written}=D+1`);
      expect(result.ok, written).toBe(true);
      expect(result.words, written).toEqual(assemble(`${canonical}=D+1`).words);
      expect(result.diagnostics[0].message, written).toBe(`The destination \`${written}\` was read as \`${canonical}\`.`);
    }
    // the canonical spellings themselves never warn
    for (const dest of Object.keys(SPEC_DEST).filter((d) => d !== "")) expect(warningsOf(`${dest}=D+1`), dest).toEqual([]);
  });
});

interface ErrorCase {
  source: string;
  line: number;
  column: number;
  message: RegExp;
  hint: RegExp;
}

describe("assemble: errors have a line, a column, a plain message and a hint", () => {
  const cases: ErrorCase[] = [
    // computations
    { source: "D=D+2", line: 1, column: 3, message: /^`D\+2` is not a computation the Hack ALU can do\.$/, hint: /Did you mean `D\+1`\?/ },
    { source: "D=A+M", line: 1, column: 3, message: /^`A\+M` mixes A and M, which the ALU cannot do\.$/, hint: /never A with M/ },
    { source: "D=M+A", line: 1, column: 3, message: /mixes A and M/, hint: /copy one of them into D/i },
    { source: "D=D+D", line: 1, column: 3, message: /^`D\+D` uses D twice/, hint: /No instruction combines D with itself/ },
    { source: "A=A-A", line: 1, column: 3, message: /^`A-A` uses A twice/, hint: /D=A then D=D\+A/ },
    { source: "D=5", line: 1, column: 3, message: /^`5` cannot be computed directly: the ALU can only produce the constants 0, 1 and -1\.$/, hint: /@5.*D=A/ },
    { source: "D=-5", line: 1, column: 3, message: /^`-5` cannot be computed directly/, hint: /@5.*D=A.*D=-D/ },
    { source: "D=d+m", line: 1, column: 3, message: /case-sensitive/, hint: /Write it in capitals: `D\+M`/ },
    { source: "d=D", line: 1, column: 1, message: /^`d` is not a destination: Hack assembly is case-sensitive\.$/, hint: /`D`/ },
    { source: "D=0-D", line: 1, column: 3, message: /not a computation/, hint: /write `-D` instead of `0-D`/ },
    { source: "JMP", line: 1, column: 1, message: /^`JMP` is a jump, not a computation\.$/, hint: /after a semicolon/ },
    { source: "AMD", line: 1, column: 1, message: /^`AMD` is a destination, not a computation\.$/, hint: /before the `=`/ },
    { source: "D=@5", line: 1, column: 3, message: /^`@5` is not a computation/, hint: /needs a line of its own/ },
    { source: "D=D M", line: 1, column: 5, message: /^Missing operator between `D` and `M`\.$/, hint: /joined by \+, -, & or \|/ },
    { source: "D=D JGT", line: 1, column: 5, message: /a jump needs a semicolon before it/, hint: /D;JGT|0;JGT/ },
    // jumps
    { source: "D;JMPP", line: 1, column: 3, message: /^`JMPP` is not a jump\.$/, hint: /Did you mean `JMP`\?/ },
    { source: "D;JNEQ", line: 1, column: 3, message: /not a jump/, hint: /Did you mean `JNE`\?/ },
    { source: "D;jmp", line: 1, column: 3, message: /case-sensitive/, hint: /`JMP`/ },
    { source: "D;D", line: 1, column: 3, message: /^`D` is a computation, not a jump\.$/, hint: /JGT/ },
    { source: "D;XYZ", line: 1, column: 3, message: /^`XYZ` is not a jump\.$/, hint: /JGT \(>0\).*JMP \(always\)/ },
    // destinations
    { source: "X=D", line: 1, column: 1, message: /^`X` is not a destination\.$/, hint: /M, D, MD, A, AM, AD or AMD/ },
    { source: "DD=D", line: 1, column: 1, message: /^The destination `DD` names D more than once\.$/, hint: /M, D, MD, A, AM, AD or AMD/ },
    { source: "A M=D", line: 1, column: 1, message: /^`A M` is not a destination\.$/, hint: /written before the `=`/ },
    { source: "D+1=D", line: 1, column: 1, message: /is not a destination/, hint: /before the `=`/ },
    // structure
    { source: "D=", line: 1, column: 3, message: /^Nothing to compute after the `=`\.$/, hint: /for example D=D\+1/ },
    { source: "=D", line: 1, column: 1, message: /^Nothing before the `=`\.$/, hint: /destination before `=`/ },
    { source: ";JMP", line: 1, column: 1, message: /^A jump needs a computation before the `;`\.$/, hint: /0;JMP/ },
    { source: "D;", line: 1, column: 3, message: /^A jump is missing after the `;`\.$/, hint: /JGT, JEQ, JGE, JLT, JNE, JLE or JMP/ },
    { source: "D=D=D", line: 1, column: 4, message: /^A second `=` in one instruction\.$/, hint: /dest=comp;jump/ },
    { source: "D;JMP;JMP", line: 1, column: 6, message: /^A second `;` in one instruction\.$/, hint: /dest=comp;jump/ },
    { source: "D;JMP=D", line: 1, column: 6, message: /^The `=` must come before the `;`\.$/, hint: /dest=comp;jump/ },
    // A-instructions
    { source: "@", line: 1, column: 1, message: /^`@` needs a number or a name after it\.$/, hint: /@17/ },
    { source: "@32768", line: 1, column: 2, message: /^`@32768` is too large: an A-instruction holds 0 to 32767\.$/, hint: /Bit 15/ },
    { source: "@40000", line: 1, column: 2, message: /too large/, hint: /D=A, then add/ },
    { source: "@99999999999999999999", line: 1, column: 2, message: /too large/, hint: /Bit 15/ },
    { source: "@-5", line: 1, column: 2, message: /^An A-instruction cannot be negative\.$/, hint: /@5.*D=-A/ },
    { source: "@12abc", line: 1, column: 2, message: /^`12abc` is not a valid number or symbol: a symbol cannot start with a digit\.$/, hint: /plain decimal digits/ },
    { source: "@1.5", line: 1, column: 2, message: /not a valid number or symbol/, hint: /letter or one of/ },
    { source: "@my var", line: 1, column: 5, message: /^A symbol or number cannot contain spaces: `my var`\.$/, hint: /my_var/ },
    { source: "@my-var", line: 1, column: 4, message: /^Unexpected `-` after `@my`\.$/, hint: /just @ and a number or a name/ },
    { source: "@=D", line: 1, column: 2, message: /^Expected a number or a name after `@`, found `=`\.$/, hint: /@17/ },
    // characters
    { source: "@#x", line: 1, column: 2, message: /^Unexpected character `#`\.$/, hint: /Comments start with \/\// },
    { source: "D=D*2", line: 1, column: 4, message: /^Unexpected character `\*`\.$/, hint: /letters, digits/ },
    { source: "D=D/2", line: 1, column: 4, message: /^A single `\/` is not part of Hack assembly\.$/, hint: /two slashes/ },
    { source: "@xé", line: 1, column: 3, message: /^Unexpected character `é`\.$/, hint: /letters, digits/ },
    // labels
    { source: "(LOOP", line: 1, column: 6, message: /^The label `LOOP` is missing its closing parenthesis\.$/, hint: /both parentheses/ },
    { source: "()", line: 1, column: 2, message: /^A label needs a name after `\(`\.$/, hint: /\(NAME\)/ },
    { source: "(", line: 1, column: 2, message: /^A label needs a name after `\(`\.$/, hint: /\(NAME\)/ },
    { source: "(1ABC)", line: 1, column: 2, message: /^`1ABC` is not a valid label name: a name cannot start with a digit\.$/, hint: /Start the name with a letter/ },
    { source: "(R1)", line: 1, column: 2, message: /^`R1` is a predefined symbol and cannot be used as a label\.$/, hint: /R0\.\.R15, SP, LCL/ },
    { source: "(SCREEN)", line: 1, column: 2, message: /predefined symbol/, hint: /SCREEN, KBD/ },
    { source: "(MY LABEL)", line: 1, column: 5, message: /^A label name cannot contain spaces: `MY LABEL`\.$/, hint: /\(MY_LABEL\)/ },
    { source: "(L) @x", line: 1, column: 5, message: /^Unexpected text after the label \(L\)\.$/, hint: /stands alone on its line/ },
    { source: "(L)\n@1\n(L)", line: 3, column: 2, message: /^The label `L` is already defined on line 1\.$/, hint: /Rename one of them/ },
  ];

  it.each(cases)("$source", ({ source, line, column, message, hint }) => {
    const result = assemble(source);
    expect(result.ok).toBe(false);
    const error = result.diagnostics.find((d) => d.severity === "error");
    expect(error, JSON.stringify(result.diagnostics)).toBeDefined();
    expect(error?.line).toBe(line);
    expect(error?.column).toBe(column);
    expect(error?.message).toMatch(message);
    expect(error?.hint).toMatch(hint);
  });

  it("every error in the table above is exactly one error (no cascade)", () => {
    for (const c of cases) {
      const count = errorsOf(c.source).length;
      expect(count, c.source).toBe(1);
    }
  });

  it("on failure words and binary are empty so a broken program cannot be run, but good lines stay in the listing", () => {
    const result = assemble("@1\nD=D+2\n@3");
    expect(result.ok).toBe(false);
    expect(result.words).toEqual([]);
    expect(result.binary).toEqual([]);
    expect(result.listing.map((l) => l.line)).toEqual([1, 3]);
  });

  it("a line with an error still takes its address, so later labels keep the right value", () => {
    const result = assemble("@1\nD=D+2\n(L)\n@L");
    expect(result.ok).toBe(false);
    expect(result.symbols.L).toBe(2);
    expect(result.listing.find((l) => l.text === "@L")?.word).toBe(2);
  });

  it("reports every bad line, in source order, each with its own line number", () => {
    const result = assemble("@1\nD=D+2\n@2\nX=D\n@40000\nD;JXX\n(1X)");
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    expect(errors.map((e) => e.line)).toEqual([2, 4, 5, 6, 7]);
  });

  it("reports a bad destination, computation and jump on one line separately", () => {
    const result = assemble("X=D+2;JXX");
    expect(result.diagnostics.map((d) => [d.line, d.column])).toEqual([[1, 1], [1, 3], [1, 7]]);
  });

  it("stops listing after 100 problems and says so, but still fails", () => {
    const source = Array.from({ length: 150 }, () => "X=D").join("\n");
    const result = assemble(source);
    expect(result.ok).toBe(false);
    expect(result.diagnostics).toHaveLength(101);
    const last = result.diagnostics[100];
    expect(last).toMatchObject({ severity: "warning", line: 0 });
    expect(last.message).toMatch(/More than 100 problems/);
  });

  it("an enormous source is refused with one plain error instead of being processed", () => {
    const result = assemble(`@1\n${"x".repeat(4_000_001)}`);
    expect(result.ok).toBe(false);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0].message).toMatch(/characters long; the limit is 4000000/);
  });
});

describe("assemble: size limits", () => {
  it("32769 instructions is an error pointing at the first one that does not fit", () => {
    const source = Array.from({ length: 32769 }, () => "@0").join("\n");
    const result = assemble(source);
    expect(result.ok).toBe(false);
    expect(result.words).toEqual([]);
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    expect(errors).toHaveLength(1);
    expect(errors[0].line).toBe(32769);
    expect(errors[0].message).toBe("The program is too long: the ROM holds 32768 instructions and this is instruction 32769.");
    expect(errors[0].hint).toMatch(/Shorten the program/);
  });

  it("labels, blank lines and comments do not count towards the 32768", () => {
    const body = Array.from({ length: 32768 }, () => "@0");
    const source = ["// header", "(START)", "", ...body, "(END)", "// footer"].join("\n");
    const result = assemble(source);
    expect(result.ok).toBe(true);
    expect(result.words).toHaveLength(32768);
    expect(result.symbols.END).toBe(32768);
  });

  it("a label at address 32768 cannot be loaded with @ (an A-instruction holds at most 32767)", () => {
    const source = [...Array.from({ length: 32767 }, () => "@0"), "@END", "(END)"].join("\n");
    const result = assemble(source);
    expect(result.ok).toBe(false);
    const error = result.diagnostics.find((d) => d.severity === "error");
    expect(error?.line).toBe(32768);
    expect(error?.message).toBe("`END` is at address 32768, which an A-instruction cannot hold (the maximum is 32767).");
  });

  it("16368 variables (RAM 16..16383) fit; the 16369th would land on the screen and is an error", () => {
    const fits = assemble(Array.from({ length: 16368 }, (_, i) => `@v${i}`).join("\n"));
    expect(fits.ok).toBe(true);
    expect(fits.words[16367]).toBe(16383);
    const tooMany = assemble(Array.from({ length: 16369 }, (_, i) => `@v${i}`).join("\n"));
    expect(tooMany.ok).toBe(false);
    const errors = tooMany.diagnostics.filter((d) => d.severity === "error");
    expect(errors).toHaveLength(1);
    expect(errors[0].line).toBe(16369);
    expect(errors[0].message).toMatch(/^Too many variables: `v16368` would need address 16384, which is the screen\.$/);
  });
});

describe("assemble: warnings never stop the output", () => {
  it("@D, @A and @M name variables, not registers, and say so", () => {
    for (const name of ["D", "A", "M"]) {
      const result = assemble(`@${name}`);
      expect(result.ok).toBe(true);
      expect(result.words).toEqual([16]);
      expect(result.diagnostics).toHaveLength(1);
      expect(result.diagnostics[0]).toMatchObject({ severity: "warning", line: 1, column: 2 });
      expect(result.diagnostics[0].message).toBe(`\`@${name}\` refers to a variable named ${name}, not to the ${name} register.`);
    }
  });

  it("a lower-case predefined name is a new variable and the warning says to use capitals", () => {
    const result = assemble("@screen\n@sp\n@r0");
    expect(result.ok).toBe(true);
    expect(result.words).toEqual([16, 17, 18]);
    expect(result.diagnostics.map((d) => d.message)).toEqual([
      "`screen` is a new variable, not the predefined symbol SCREEN.",
      "`sp` is a new variable, not the predefined symbol SP.",
      "`r0` is a new variable, not the predefined symbol R0.",
    ]);
    expect(result.diagnostics[0].hint).toBe("Predefined symbols are written in capitals: @SCREEN.");
  });

  it("a misspelt label used as a jump target warns, suggests the label, and still assembles", () => {
    const result = assemble("(LOOP)\n@LOPP\n0;JMP");
    expect(result.ok).toBe(true);
    expect(result.words[0]).toBe(16); // the label takes no address, so @LOPP is instruction 0
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({ severity: "warning", line: 2, column: 2 });
    expect(result.diagnostics[0].message).toBe("`LOPP` is used as a jump target, but there is no label (LOPP). It became the variable at RAM address 16, so the jump will not go where you expect.");
    expect(result.diagnostics[0].hint).toMatch(/Did you mean the label `LOOP`\?/);
  });

  it("with no similar label, the hint says to add the label", () => {
    const result = assemble("@NOWHERE\nD;JGT");
    expect(result.diagnostics[0].hint).toBe("Add a line (NOWHERE) where the jump should land.");
  });

  it("does not warn for a defined label, a predefined symbol, a number, or a variable not followed by a jump", () => {
    expect(warningsOf("(L)\n@L\n0;JMP")).toEqual([]);
    expect(warningsOf("@R5\n0;JMP")).toEqual([]);
    expect(warningsOf("@100\n0;JMP")).toEqual([]);
    expect(warningsOf("@x\nD=M\n@y\nM=D")).toEqual([]);
    expect(warningsOf("@x\nA=M\n0;JMP")).toEqual([]);
  });

  it("warnings come back in source order together with errors", () => {
    const result = assemble("@D\nD=D+2\nDM=D");
    expect(result.diagnostics.map((d) => [d.line, d.severity])).toEqual([[1, "warning"], [2, "error"], [3, "warning"]]);
  });
});

describe("assemble: never throws", () => {
  it("returns a result for 400 seeded garbage inputs, and ok is exactly 'no error diagnostic'", () => {
    const rng = createRng(4242);
    const alphabet = ["@", "(", ")", "=", ";", "+", "-", "&", "|", "!", "/", " ", "\t", "\n", "\r", "D", "A", "M", "J", "M", "P", "1", "0", "x", "_", ".", "$", ":", "#", "é", "\u{1F600}", "9"];
    for (let i = 0; i < 400; i++) {
      let source = "";
      const length = rng.int(0, 80);
      for (let j = 0; j < length; j++) source += rng.pick(alphabet);
      const result = assemble(source);
      const hasError = result.diagnostics.some((d) => d.severity === "error");
      expect(result.ok, JSON.stringify(source)).toBe(!hasError);
      if (!result.ok) expect(result.words).toEqual([]);
      else expect(result.words).toHaveLength(result.listing.length);
      for (const d of result.diagnostics) {
        expect(d.message.length).toBeGreaterThan(0);
        expect(d.line).toBeGreaterThanOrEqual(0);
        expect(d.column).toBeGreaterThanOrEqual(0);
      }
    }
  });
});

// ---- Random programs with independently computed expectations --------------------------------------

const GENERATOR_PREDEFINED: Record<string, number> = {
  R0: 0, R1: 1, R2: 2, R3: 3, R4: 4, R5: 5, R6: 6, R7: 7, R8: 8, R9: 9, R10: 10, R11: 11, R12: 12, R13: 13, R14: 14, R15: 15,
  SP: 0, LCL: 1, ARG: 2, THIS: 3, THAT: 4, SCREEN: 16384, KBD: 24576,
};
const LABEL_POOL = ["LOOP", "END", "L1", "next.step", "Foo$bar", "_t", "a:b", "Sys.init$ret.0"];
const VARIABLE_POOL = ["x", "count", "i", "sum", "tmp", "p.q", "v$1", "ptr_2", "Main.0", "z9"];
const ALIAS_OF: Record<string, string> = {
  "D+A": "A+D", "D+M": "M+D", "D&A": "A&D", "D&M": "M&D", "D|A": "A|D", "D|M": "M|D", "D+1": "1+D", "A+1": "1+A", "M+1": "1+M",
};

type Planned =
  | { kind: "number"; value: number }
  | { kind: "predefined"; name: string }
  | { kind: "label"; name: string }
  | { kind: "variable"; name: string }
  | { kind: "c"; dest: string; comp: string; jump: string };

interface Generated {
  source: string;
  words: number[];
  instructionLines: number[];
  labels: Record<string, number>;
  variables: Record<string, number>;
}

function spaces(rng: Rng): string {
  return rng.pick(["", "", " ", "  ", "\t", " \t "]);
}

function renderC(rng: Rng, dest: string, comp: string, jump: string): string {
  let destText = dest;
  if (dest.length > 1 && rng.int(0, 5) === 0) destText = [...dest].reverse().join(""); // another letter order
  let compText = comp;
  if (Object.hasOwn(ALIAS_OF, comp) && rng.int(0, 3) === 0) compText = ALIAS_OF[comp];
  compText = compText.split(/([-+&|!])/).filter((part) => part !== "").join(rng.bool() ? "" : " ");
  let text = "";
  if (dest !== "") text += `${destText}${spaces(rng)}=${spaces(rng)}`;
  text += compText;
  if (jump !== "") text += `${spaces(rng)};${spaces(rng)}${jump}`;
  return text;
}

function generate(seed: number): Generated {
  const rng = createRng(seed);
  const cInstructions = allSpecCInstructions();
  const count = rng.int(1, 40);
  const labelNames = LABEL_POOL.filter(() => rng.int(0, 2) === 0);
  const placed = new Map<number, string[]>();
  const labels: Record<string, number> = {};
  for (const name of labelNames) {
    const at = rng.int(0, count);
    labels[name] = at;
    placed.set(at, [...(placed.get(at) ?? []), name]);
  }
  const plan: Planned[] = [];
  for (let i = 0; i < count; i++) {
    const roll = rng.int(0, 9);
    if (roll < 2) plan.push({ kind: "number", value: rng.bool() ? rng.int(0, 40) : rng.int(0, 32767) });
    else if (roll < 3) plan.push({ kind: "predefined", name: rng.pick(Object.keys(GENERATOR_PREDEFINED)) });
    else if (roll < 4 && labelNames.length > 0) plan.push({ kind: "label", name: rng.pick(labelNames) });
    else if (roll < 6) plan.push({ kind: "variable", name: rng.pick(VARIABLE_POOL) });
    else {
      const c = rng.pick(cInstructions);
      plan.push({ kind: "c", dest: c.dest, comp: c.comp, jump: c.jump });
    }
  }
  // expectations, computed from the plan and the rules alone
  const variables: Record<string, number> = {};
  let nextVariable = 16;
  const words: number[] = [];
  const lookup = new Map(cInstructions.map((c) => [`${c.dest}|${c.comp}|${c.jump}`, c.word]));
  for (const item of plan) {
    if (item.kind === "number") words.push(item.value);
    else if (item.kind === "predefined") words.push(GENERATOR_PREDEFINED[item.name]);
    else if (item.kind === "label") words.push(labels[item.name]);
    else if (item.kind === "variable") {
      if (!Object.hasOwn(variables, item.name)) variables[item.name] = nextVariable++;
      words.push(variables[item.name]);
    } else words.push(lookup.get(`${item.dest}|${item.comp}|${item.jump}`) as number);
  }
  // rendering with noise
  const lines: string[] = [];
  const instructionLines: number[] = [];
  const noise = (): void => {
    const roll = rng.int(0, 7);
    if (roll === 0) lines.push("");
    else if (roll === 1) lines.push(`${spaces(rng)}// note ${rng.int(0, 99)} @1 (X) D=D+2`);
  };
  for (let i = 0; i <= count; i++) {
    for (const name of placed.get(i) ?? []) {
      noise();
      lines.push(`${spaces(rng)}(${spaces(rng)}${name}${spaces(rng)})${spaces(rng)}${rng.bool() ? "" : "// label"}`);
    }
    if (i === count) break;
    noise();
    const item = plan[i];
    let text: string;
    if (item.kind === "number") {
      const padded = rng.int(0, 4) === 0 ? String(item.value).padStart(6, "0") : String(item.value);
      text = `@${spaces(rng)}${padded}`;
    } else if (item.kind === "c") text = renderC(rng, item.dest, item.comp, item.jump);
    else text = `@${spaces(rng)}${item.name}`;
    lines.push(`${spaces(rng)}${text}${spaces(rng)}${rng.int(0, 3) === 0 ? " // trailing" : ""}`);
    instructionLines.push(lines.length);
  }
  return { source: lines.join(rng.pick(["\n", "\r\n"])), words, instructionLines, labels, variables };
}

describe("assemble: 300 seeded random programs against independently computed expectations", () => {
  it("words, listing lines, label addresses and variable addresses all match", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const generated = generate(seed);
      const result = assemble(generated.source);
      const where = `seed ${seed}\n${generated.source}`;
      expect(result.diagnostics.filter((d) => d.severity === "error"), where).toEqual([]);
      expect(result.ok, where).toBe(true);
      expect(result.words, where).toEqual(generated.words);
      expect(result.listing.map((l) => l.line), where).toEqual(generated.instructionLines);
      expect(result.listing.map((l) => l.address), where).toEqual(generated.words.map((_, i) => i));
      for (const [name, address] of Object.entries(generated.labels)) expect(result.symbols[name], `${where}\nlabel ${name}`).toBe(address);
      for (const [name, address] of Object.entries(generated.variables)) expect(result.symbols[name], `${where}\nvariable ${name}`).toBe(address);
    }
  });

  it("the generator really exercises labels, variables, aliases, reversed destinations and CRLF", () => {
    let labels = 0; let variables = 0; let aliases = 0; let reversed = 0; let crlf = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const g = generate(seed);
      labels += Object.keys(g.labels).length;
      variables += Object.keys(g.variables).length;
      if (g.source.includes("\r\n")) crlf++;
      if (/[AD]\s*\+\s*[DAM]|1\s*\+\s*[DAM]/.test(g.source)) aliases++;
      if (/\b(DM|MA|DA|DMA|MDA|ADM|DAM|MAD)\s*=/.test(g.source)) reversed++;
    }
    expect(labels).toBeGreaterThan(300);
    expect(variables).toBeGreaterThan(300);
    expect(aliases).toBeGreaterThan(30);
    expect(reversed).toBeGreaterThan(10);
    expect(crlf).toBeGreaterThan(100);
  });
});
