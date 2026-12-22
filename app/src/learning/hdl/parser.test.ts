import { describe, expect, it } from "vitest";
import { parseChip } from "./parser";
import { tokenize } from "./lexer";

// Positions in these tests are derived by hand from the source text (1-based line and column, a
// tab counts as one column). Sources are written as arrays of lines so the numbering is visible.
const src = (...lines: string[]) => lines.join("\n");

const PLAIN = src(
  "CHIP Plain {",          // 1
  "  IN in, en;",          // 2
  "  OUT out;",            // 3
  "  PARTS:",              // 4
  "  Nand(a=in, b=en, out=out);", // 5
  "}",                     // 6
);

describe("lexer", () => {
  it("numbers lines for LF, CRLF and lone CR line ends, and counts columns from 1", () => {
    const { tokens } = tokenize("a\r\nb\rc\nd");
    expect(tokens.map(t => [t.text, t.line, t.column])).toEqual([["a", 1, 1], ["b", 2, 1], ["c", 3, 1], ["d", 4, 1], ["", 4, 2]]);
  });

  it("skips comments but keeps counting the lines inside block comments", () => {
    const { tokens, diagnostics } = tokenize("a // tail\n/* one\ntwo\r\nthree */ b /**/ c");
    expect(diagnostics).toEqual([]);
    expect(tokens.map(t => [t.text, t.line, t.column]).slice(0, 3)).toEqual([["a", 1, 1], ["b", 4, 10], ["c", 4, 17]]);
  });

  it("lexes a range as number, dots, number, even without spaces", () => {
    const { tokens } = tokenize("a[0..15]");
    expect(tokens.map(t => t.text)).toEqual(["a", "[", "0", "..", "15", "]", ""]);
    expect(tokens[2].value).toBe(0);
    expect(tokens[4].value).toBe(15);
  });

  it("ignores a byte-order mark at the start of the file", () => {
    const { tokens, diagnostics } = tokenize("﻿CHIP");
    expect(diagnostics).toEqual([]);
    expect(tokens[0]).toMatchObject({ text: "CHIP", line: 1, column: 1 });
  });
});

describe("parseChip: the accepted language", () => {
  it("parses a chip with scalar pins and records declaration widths", () => {
    const result = parseChip(PLAIN);
    expect(result.diagnostics).toEqual([]);
    expect(result.chip?.name).toBe("Plain");
    expect(result.chip?.inputs).toEqual([{ name: "in", width: 1 }, { name: "en", width: 1 }]);
    expect(result.chip?.outputs).toEqual([{ name: "out", width: 1 }]);
    expect(result.chip?.parts).toHaveLength(1);
    expect(result.chip?.parts[0].chip).toBe("Nand");
    expect(result.chip?.parts[0].bindings.map(b => [b.pin.name, b.net.kind === "net" ? b.net.name : "const"])).toEqual([["a", "in"], ["b", "en"], ["out", "out"]]);
  });

  it("parses bus widths 1 to 32 and sub-bus ranges on both sides of a binding", () => {
    const text = src(
      "CHIP Wide {",
      "  IN a[16], b[32], sel;",
      "  OUT out[16];",
      "  PARTS:",
      "  Mux16(a[0..7]=a[8..15], a[8..15]=a[0..7], b=b2, sel=sel, out[3]=out[0], out[0..2]=x[4..6]);",
      "}",
    );
    const { chip, diagnostics } = parseChip(text);
    expect(diagnostics).toEqual([]);
    expect(chip?.inputs).toEqual([{ name: "a", width: 16 }, { name: "b", width: 32 }, { name: "sel", width: 1 }]);
    const [first, second, , , third, fourth] = chip!.parts[0].bindings;
    expect([first.pin.lo, first.pin.hi]).toEqual([0, 7]);
    expect(first.net).toMatchObject({ kind: "net", name: "a", lo: 8, hi: 15 });
    expect([second.pin.lo, second.pin.hi]).toEqual([8, 15]);
    expect([third.pin.lo, third.pin.hi]).toEqual([3, 3]);
    expect(third.net).toMatchObject({ lo: 0, hi: 0 });
    expect([fourth.pin.lo, fourth.pin.hi]).toEqual([0, 2]);
    expect(fourth.net).toMatchObject({ lo: 4, hi: 6 });
  });

  it("leaves lo and hi undefined for a whole pin or net", () => {
    const { chip } = parseChip(PLAIN);
    const binding = chip!.parts[0].bindings[0];
    expect(binding.pin.lo).toBeUndefined();
    expect(binding.pin.hi).toBeUndefined();
  });

  it("reads true and false as constants and refuses to slice them", () => {
    const { chip } = parseChip("CHIP K { IN a; OUT o; PARTS: And(a=a, b=true, out=o); And(a=false, b=a, out=x); }");
    const bindings = chip!.parts.map(p => p.bindings[1].net);
    expect(bindings[0]).toMatchObject({ kind: "const", value: 1 });
    expect(chip!.parts[1].bindings[0].net).toMatchObject({ kind: "const", value: 0 });
  });

  it("accepts empty IN and OUT lists and omitted sections", () => {
    expect(parseChip("CHIP Src { IN ; OUT o; PARTS: DFF(in=o, out=o); }").diagnostics).toEqual([]);
    expect(parseChip("CHIP Sink { IN a; OUT ; PARTS: }").diagnostics).toEqual([]);
    const omitted = parseChip("CHIP Bare { PARTS: }");
    expect(omitted.diagnostics).toEqual([]);
    expect(omitted.chip?.inputs).toEqual([]);
    expect(omitted.chip?.outputs).toEqual([]);
  });

  it("accepts a part with no connections, comments everywhere, tabs and Windows line ends", () => {
    const text = "// header\r\nCHIP /* name */ C\t{\r\n\tIN a; // in\r\n\tOUT o;\r\n\tPARTS: /* none */\r\n\tNop();\r\n}\r\n";
    const { chip, diagnostics } = parseChip(text);
    expect(diagnostics).toEqual([]);
    expect(chip?.parts[0]).toMatchObject({ chip: "Nop", bindings: [] });
  });

  it("records source ranges of the chip, name, pins, parts, bindings and slices", () => {
    const text = src(
      "CHIP R {",                      // 1
      "  IN a[8];",                    // 2   a at col 6, [8] ends col 10
      "  OUT o;",                      // 3
      "  PARTS:",                      // 4
      "  Foo(in[0..3]=a[4..7]);",      // 5   Foo at col 3; in at 7; a at 18
      "}",                             // 6
    );
    const { chip } = parseChip(text);
    expect(chip!.range).toEqual({ line: 1, column: 1, endLine: 6, endColumn: 2 });
    expect(chip!.nameRange).toEqual({ line: 1, column: 6, endLine: 1, endColumn: 7 });
    expect(chip!.inputRanges[0]).toEqual({ line: 2, column: 6, endLine: 2, endColumn: 10 });
    const part = chip!.parts[0];
    expect(part.chipRange).toEqual({ line: 5, column: 3, endLine: 5, endColumn: 6 });
    expect(part.range).toEqual({ line: 5, column: 3, endLine: 5, endColumn: 25 });
    const binding = part.bindings[0];
    expect(binding.pin.range).toEqual({ line: 5, column: 7, endLine: 5, endColumn: 15 });
    expect(binding.net.range).toEqual({ line: 5, column: 16, endLine: 5, endColumn: 23 });
    expect(binding.range).toEqual({ line: 5, column: 7, endLine: 5, endColumn: 23 });
  });

  it("allows an identifier made of underscores and digits, and treats other keywords' lookalikes as names", () => {
    const { chip, diagnostics } = parseChip("CHIP _x1 { IN _a, b_2; OUT out_; PARTS: In(a=_a, b=b_2, out=out_); }");
    expect(diagnostics).toEqual([]);
    expect(chip?.inputs.map(p => p.name)).toEqual(["_a", "b_2"]);
    expect(chip?.parts[0].chip).toBe("In");
  });
});

interface ErrorCase {
  name: string;
  source: string;
  code: string;
  line: number;
  column: number;
  /** Words the message or hint should contain (case-insensitive), to prove it is plain English. */
  words?: string[];
}

const ERROR_CASES: ErrorCase[] = [
  { name: "empty file", source: "", code: "parse.empty", line: 1, column: 1 },
  { name: "only a comment", source: "// nothing here\n", code: "parse.empty", line: 2, column: 1 },
  { name: "missing CHIP keyword", source: src("Not {", "  IN a;", "}"), code: "parse.expected-chip", line: 1, column: 1, words: ["CHIP"] },
  { name: "lower-case CHIP", source: src("chip Not {", "  IN a;", "}"), code: "parse.expected-chip", line: 1, column: 1, words: ["capital"] },
  { name: "missing chip name", source: "CHIP {\n  IN a;\n}", code: "parse.expected-name", line: 1, column: 6, words: ["chip name"] },
  { name: "reserved word as chip name", source: "CHIP true {\n  IN a;\n}", code: "parse.reserved-name", line: 1, column: 6, words: ["reserved"] },
  { name: "missing opening brace", source: src("CHIP Bad", "  IN a;", "  PARTS:", "}"), code: "parse.expected-brace-open", line: 1, column: 9 },
  { name: "invalid character", source: src("CHIP Bad {", "  IN a#;", "}"), code: "lex.unexpected-character", line: 2, column: 7 },
  { name: "arrow written instead of pin=net", source: src("CHIP Bad {", "  IN a;", "  OUT o;", "  PARTS:", "  Nand(a->a);", "}"), code: "lex.unexpected-character", line: 5, column: 9, words: ["arrow"] },
  { name: "pasted non-breaking space", source: "CHIP Bad {\n  IN a;\n}", code: "lex.unexpected-character", line: 2, column: 5, words: ["space"] },
  { name: "unterminated block comment", source: src("CHIP Bad {", "  /* never closed", "  IN a;", "}"), code: "lex.unterminated-comment", line: 2, column: 3 },
  { name: "name starting with a digit", source: src("CHIP Bad {", "  IN 2x;", "}"), code: "lex.bad-name", line: 2, column: 6 },
  { name: "IN list missing semicolon", source: src("CHIP Bad {", "  IN a, b", "  OUT o;", "  PARTS:", "}"), code: "parse.expected-semicolon", line: 2, column: 10 },
  { name: "bus width zero", source: src("CHIP Bad {", "  IN a[0];", "}"), code: "parse.bad-width", line: 2, column: 8 },
  { name: "bus width over 32", source: src("CHIP Bad {", "  IN a[33];", "}"), code: "parse.bad-width", line: 2, column: 8, words: ["32"] },
  { name: "bus width missing", source: src("CHIP Bad {", "  IN a[];", "}"), code: "parse.expected-width", line: 2, column: 8 },
  { name: "range used as a declared width", source: src("CHIP Bad {", "  IN a[0..7];", "}"), code: "parse.width-range", line: 2, column: 9 },
  { name: "declared width not closed", source: src("CHIP Bad {", "  IN a[16;", "}"), code: "parse.expected-bracket", line: 2, column: 10 },
  { name: "duplicate pin in a list", source: src("CHIP Bad {", "  IN a, a;", "}"), code: "parse.duplicate-pin", line: 2, column: 9, words: ["twice", "line 2, column 6"] },
  { name: "same name as input and output", source: src("CHIP Bad {", "  IN a;", "  OUT a;", "}"), code: "parse.duplicate-pin", line: 3, column: 7 },
  { name: "reserved word as pin name", source: src("CHIP Bad {", "  IN true;", "}"), code: "parse.reserved-name", line: 2, column: 6 },
  { name: "trailing comma in a pin list", source: src("CHIP Bad {", "  IN a, b,;", "}"), code: "parse.expected-pin-name", line: 2, column: 11 },
  { name: "missing comma between pins", source: src("CHIP Bad {", "  IN a b;", "}"), code: "parse.expected-comma", line: 2, column: 7 },
  { name: "OUT before IN", source: src("CHIP Bad {", "  OUT o;", "  IN a;", "}"), code: "parse.section-order", line: 3, column: 3 },
  { name: "BUILTIN is not supported", source: src("CHIP Bad {", "  IN a;", "  BUILTIN Not;", "}"), code: "parse.unsupported-keyword", line: 3, column: 3, words: ["PARTS"] },
  { name: "CLOCKED is not supported", source: src("CHIP Bad {", "  IN a;", "  CLOCKED a;", "}"), code: "parse.unsupported-keyword", line: 3, column: 3, words: ["DFF"] },
  { name: "unknown section word", source: src("CHIP Bad {", "  IN a;", "  WIRES x;", "}"), code: "parse.expected-section", line: 3, column: 3 },
  { name: "missing PARTS keyword", source: src("CHIP Bad {", "  IN a;", "}"), code: "parse.expected-parts", line: 3, column: 1 },
  { name: "missing colon after PARTS", source: src("CHIP Bad {", "  IN a;", "  PARTS", "  Foo(a=a);", "}"), code: "parse.expected-colon", line: 3, column: 8 },
  { name: "IN inside PARTS", source: src("CHIP Bad {", "  PARTS:", "  IN a;", "}"), code: "parse.section-in-parts", line: 3, column: 3 },
  { name: "part without parentheses", source: src("CHIP Bad {", "  IN a;", "  PARTS:", "  Nand a=a;", "}"), code: "parse.expected-paren-open", line: 4, column: 7 },
  { name: "part starting with a number", source: src("CHIP Bad {", "  IN a;", "  PARTS:", "  3(a=a);", "}"), code: "parse.expected-chip-name", line: 4, column: 3 },
  { name: "constant as a chip", source: src("CHIP Bad {", "  IN a;", "  PARTS:", "  true(a=a);", "}"), code: "parse.expected-chip-name", line: 4, column: 3 },
  { name: "missing equals sign", source: src("CHIP Bad {", "  IN a;", "  PARTS:", "  Nand(a a);", "}"), code: "parse.expected-equals", line: 4, column: 9 },
  { name: "missing net after equals", source: src("CHIP Bad {", "  IN a;", "  PARTS:", "  Nand(a=, b=x);", "}"), code: "parse.expected-net", line: 4, column: 10 },
  { name: "number used as a net", source: src("CHIP Bad {", "  IN a;", "  PARTS:", "  Nand(a=1, b=x);", "}"), code: "parse.expected-net", line: 4, column: 10, words: ["true or false"] },
  { name: "constant written as a pin", source: src("CHIP Bad {", "  IN a;", "  PARTS:", "  Nand(true=a);", "}"), code: "parse.expected-pin-name", line: 4, column: 8 },
  { name: "missing comma between connections", source: src("CHIP Bad {", "  IN a;", "  PARTS:", "  Nand(a=a b=x);", "}"), code: "parse.expected-comma", line: 4, column: 11 },
  { name: "semicolon where a parenthesis belongs", source: src("CHIP Bad {", "  IN a;", "  PARTS:", "  Nand(a=a, b=x;", "}"), code: "parse.expected-paren-close", line: 4, column: 16 },
  { name: "missing semicolon after a part", source: src("CHIP Bad {", "  IN a;", "  PARTS:", "  Nand(a=a, b=x)", "}"), code: "parse.expected-semicolon", line: 4, column: 17 },
  { name: "trailing comma in a connection list", source: src("CHIP Bad {", "  IN a;", "  PARTS:", "  Nand(a=a, b=x,);", "}"), code: "parse.expected-pin-name", line: 4, column: 17 },
  { name: "backwards bit range", source: src("CHIP Bad {", "  IN a[16];", "  PARTS:", "  Not16(in=a[7..0]);", "}"), code: "parse.backwards-range", line: 4, column: 14, words: ["0..7"] },
  { name: "bit index over 31", source: src("CHIP Bad {", "  IN a[16];", "  PARTS:", "  Not16(in=a[40]);", "}"), code: "parse.bad-index", line: 4, column: 14, words: ["31"] },
  { name: "bit number missing in a subscript", source: src("CHIP Bad {", "  IN a[16];", "  PARTS:", "  Not16(in=a[]);", "}"), code: "parse.expected-bit", line: 4, column: 14 },
  { name: "second number of a range missing", source: src("CHIP Bad {", "  IN a[16];", "  PARTS:", "  Not16(in=a[3..]);", "}"), code: "parse.expected-bit", line: 4, column: 17 },
  { name: "subscript not closed", source: src("CHIP Bad {", "  IN a[16];", "  PARTS:", "  Not16(in=a[3, out=o);", "}"), code: "parse.expected-bracket", line: 4, column: 15 },
  { name: "slice of a constant", source: src("CHIP Bad {", "  IN a;", "  PARTS:", "  Nand(a=true[0], b=x);", "}"), code: "parse.const-slice", line: 4, column: 14, words: ["cannot be sliced"] },
  { name: "chip never closed", source: src("CHIP Bad {", "  IN a;", "  PARTS:", "  Nand(a=a, b=x);"), code: "parse.unclosed-chip", line: 4, column: 18 },
  { name: "text after the closing brace", source: src("CHIP Bad {", "  IN a;", "  PARTS:", "}", "stray"), code: "parse.trailing", line: 5, column: 1 },
  { name: "a second chip in the same file", source: src("CHIP A {", "  PARTS:", "}", "CHIP B {", "  PARTS:", "}"), code: "parse.second-chip", line: 4, column: 1, words: ["own file"] },
];

describe("parseChip: syntax errors with exact positions", () => {
  it("has at least 25 distinct error cases", () => {
    expect(new Set(ERROR_CASES.map(c => c.code)).size).toBeGreaterThanOrEqual(25);
  });

  it.each(ERROR_CASES.map(c => [c.name, c] as const))("reports %s", (_name, c) => {
    const { chip, diagnostics } = parseChip(c.source);
    expect(chip).toBeUndefined();
    const found = diagnostics.find(d => d.code === c.code);
    expect(found, `codes found: ${diagnostics.map(d => `${d.code}@${d.line}:${d.column}`).join(", ")}`).toBeDefined();
    expect([found!.line, found!.column]).toEqual([c.line, c.column]);
    expect(found!.severity).toBe("error");
    expect(found!.message.length).toBeGreaterThan(10);
    const text = `${found!.message} ${found!.hint ?? ""}`.toLowerCase();
    for (const word of c.words ?? []) expect(text).toContain(word.toLowerCase());
  });

  it("every error message ends like a sentence and carries a hint or a precise statement", () => {
    for (const c of ERROR_CASES) {
      const found = parseChip(c.source).diagnostics.find(d => d.code === c.code)!;
      expect(found.message.endsWith(".") || found.message.endsWith(")"), `${c.name}: ${found.message}`).toBe(true);
      expect(found.hint, `${c.name} has no hint`).toBeTruthy();
    }
  });

  it("rejects a source over the 64 KiB cap before reading it", () => {
    const { chip, diagnostics } = parseChip(" ".repeat(65537));
    expect(chip).toBeUndefined();
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({ code: "parse.too-large", line: 1, column: 1 });
    expect(diagnostics[0].message).toContain("65,536");
    expect(parseChip(`${PLAIN}${" ".repeat(65536 - PLAIN.length)}`).diagnostics).toEqual([]); // exactly 64 KiB is fine
  });

  it("honours a configured source cap", () => {
    expect(parseChip(PLAIN, { limits: { maxSourceChars: 20 } }).diagnostics[0].code).toBe("parse.too-large");
  });
});

describe("parseChip: error recovery reports several diagnostics", () => {
  it("reports each broken part once and keeps going", () => {
    const text = src(
      "CHIP Many {",                 // 1
      "  IN a, b;",                  // 2
      "  OUT o;",                    // 3
      "  PARTS:",                    // 4
      "  Nand(a=a b=b, out=x);",     // 5   missing comma (col 12)
      "  Nand(a=x, b==b, out=o);",   // 6   "=" where a net belongs (col 15)
      "  Nand(a=a, b=b, out=y)",     // 7   missing semicolon (col 24)
      "  Nand(a=y, b=y, out=z);",    // 8
      "}",
    );
    const { chip, diagnostics } = parseChip(text);
    expect(chip).toBeUndefined();
    expect(diagnostics.map(d => [d.code, d.line, d.column])).toEqual([
      ["parse.expected-comma", 5, 11],
      ["parse.expected-net", 6, 15],
      ["parse.expected-semicolon", 7, 24],
    ]);
  });

  it("does not let a forgotten semicolon or parenthesis swallow the next part", () => {
    const text = src(
      "CHIP M {",             // 1
      "  IN a;",              // 2
      "  OUT o;",             // 3
      "  PARTS:",             // 4
      "  Not(in=a, out=x)",   // 5   the ")" ends at column 18, so the missing ";" is reported at 19
      "  Not(in=x, out=o",    // 6   "o" ends at column 17, so the missing ")" is reported at 18
      "  Not(in=o, out=o);",  // 7   intact
      "}",
    );
    expect(parseChip(text).diagnostics.map(d => `${d.code}@${d.line}:${d.column}`)).toEqual([
      "parse.expected-semicolon@5:19",
      "parse.expected-paren-close@6:18",
    ]);
  });

  it("combines lexical and syntax errors in source order", () => {
    const text = src("CHIP Lex {", "  IN a$;", "  OUT o;", "  PARTS:", "  Nand(a=a, b=a, out=o)", "}");
    expect(parseChip(text).diagnostics.map(d => [d.code, d.line])).toEqual([["lex.unexpected-character", 2], ["parse.expected-semicolon", 5]]);
  });

  it("stops after 50 errors with a closing note instead of flooding", () => {
    const parts = Array.from({ length: 80 }, () => "  Nand(a=,);").join("\n");
    const { diagnostics } = parseChip(`CHIP Flood {\n  IN a;\n  PARTS:\n${parts}\n}`);
    expect(diagnostics.length).toBeLessThanOrEqual(51);
    expect(diagnostics[diagnostics.length - 1].code).toBe("parse.too-many-errors");
  });

  it("never loops forever on garbage", () => {
    const garbage = "CHIP { ] ) ( ; ; } } PARTS: IN OUT [[[ ... a=b=c ,,, ".repeat(200);
    const { chip, diagnostics } = parseChip(garbage);
    expect(chip).toBeUndefined();
    expect(diagnostics.length).toBeGreaterThan(0);
  });

  it("returns diagnostics in ascending position order", () => {
    const { diagnostics } = parseChip(src("CHIP {", "  IN a[0];", "  OUT o[99];", "  PARTS:", "  X(a=);", "}"));
    const positions = diagnostics.map(d => d.line * 1000 + d.column);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(diagnostics.length).toBeGreaterThanOrEqual(4);
  });
});
