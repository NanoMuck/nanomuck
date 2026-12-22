import { describe, expect, it } from "vitest";
import { describeChip } from "./describe";
import { makeLibrary } from "./library";
import { Machine } from "./simulate";
import { TEST_CHIPS } from "./testChips";
import type { Diagnostic } from "./types";

const src = (...lines: string[]) => lines.join("\n");
const build = (source: string, learner: Record<string, string> = {}, limits = {}, prefer: "learner" | "builtin" = "learner") =>
  Machine.build(source, makeLibrary({ learner, prefer }), limits);
const errorsOf = (diagnostics: Diagnostic[]) => diagnostics.filter(d => d.severity === "error");
const warningsOf = (diagnostics: Diagnostic[]) => diagnostics.filter(d => d.severity === "warning");

// Header shared by the semantic cases. Line 5 is the first part.
const T = (...parts: string[]) => src("CHIP T {", "  IN a, b[4], sel;", "  OUT o;", "  PARTS:", ...parts, "}");

interface Case {
  name: string;
  source: string;
  code: string;
  line: number;
  column: number;
  /** Fragments the message or hint must contain. */
  words?: string[];
}

const CASES: Case[] = [
  { name: "unknown chip with a spelling suggestion", source: T("  Nnad(a=a, b=a, out=o);"), code: "elab.unknown-chip", line: 5, column: 3, words: ["Unknown chip", "Nnad", "Did you mean", "Nand"] },
  { name: "unknown chip with nothing close", source: T("  Zorgblat(a=a, out=o);"), code: "elab.unknown-chip", line: 5, column: 3, words: ["Zorgblat", "Nand and DFF"] },
  { name: "unknown pin", source: T("  Nand(a=a, b=a, c=a, out=o);"), code: "elab.unknown-pin", line: 5, column: 18, words: ['no pin called "c"', "a, b (inputs)", "out (output)"] },
  { name: "unknown pin with a spelling suggestion", source: T("  Mux(a=a, b=a, sell=sel, out=o);"), code: "elab.unknown-pin", line: 5, column: 17, words: ["Did you mean", '"sel"'] },
  { name: "input pin connected twice", source: T("  Nand(a=a, b=a, a=b[0], out=o);"), code: "elab.pin-twice", line: 5, column: 18, words: ["connected twice"] },
  { name: "input pin not connected", source: T("  Nand(a=a, out=o);"), code: "elab.input-unconnected", line: 5, column: 3, words: ['"b"', "not connected"] },
  { name: "bus input only partly connected", source: T("  Not16(in[0..3]=b, out=x);", "  Nand(a=a, b=a, out=o);"), code: "elab.input-unconnected", line: 5, column: 3, words: ["4..15", '"in"'] },
  { name: "width mismatch between pin and net", source: T("  Not16(in=b, out=x);", "  Nand(a=a, b=a, out=o);"), code: "elab.width-mismatch", line: 5, column: 9, words: ["16 bits wide", "4 bits wide", '"b"'] },
  { name: "width mismatch between slices", source: T("  Not16(in[0..7]=b, out=x);", "  Nand(a=a, b=a, out=o);"), code: "elab.width-mismatch", line: 5, column: 9, words: ["8 bits", "4 bits"] },
  { name: "bit of a one-wire pin", source: T("  Nand(a[3]=a, b=a, out=o);"), code: "elab.slice-range", line: 5, column: 8, words: ["1 bit wide", "does not exist"] },
  { name: "slice past the end of a pin of the chip", source: T("  Nand(a=b[4], b=a, out=o);"), code: "elab.slice-range", line: 5, column: 10, words: ["only 4 bits wide", "b[4]"] },
  { name: "net read but never driven", source: T("  Nand(a=x, b=a, out=o);"), code: "elab.undriven", line: 5, column: 10, words: ['"x"', "nothing drives it"] },
  { name: "net driven by two parts", source: T("  Nand(a=a, b=a, out=x);", "  Nand(a=a, b=a, out=x);", "  Nand(a=x, b=x, out=o);"), code: "elab.multiple-drivers", line: 6, column: 22, words: ["more than one part", "Nand (line 5)", "Nand (line 6)"] },
  { name: "output pin of the chip never driven", source: T("  Nand(a=a, b=a, out=x);"), code: "elab.output-undriven", line: 3, column: 7, words: ['"o"', "never driven"] },
  { name: "an input of the chip driven by a part", source: T("  Nand(a=a, b=a, out=a);", "  Nand(a=a, b=a, out=o);"), code: "elab.drives-input", line: 5, column: 22, words: ['"a"', "input"] },
  { name: "an output connected to a constant", source: T("  Nand(a=a, b=a, out=true);", "  Nand(a=a, b=a, out=o);"), code: "elab.drives-constant", line: 5, column: 22, words: ["constant"] },
  { name: "a chip that uses itself", source: T("  T(a=a, b=b, sel=sel, o=o);"), code: "elab.recursion", line: 5, column: 3, words: ["uses itself"] },
  { name: "a combinational loop is spelled out", source: T("  Not(in=x, out=y);", "  Not(in=y, out=x);", "  Nand(a=x, b=y, out=o);"), code: "elab.comb-loop", line: 5, column: 3, words: ["y -> x -> y", "Not (line 5)", "Not (line 6)", "DFF"] },
  { name: "a gate feeding its own input", source: T("  Not(in=x, out=x);", "  Nand(a=x, b=x, out=o);"), code: "elab.comb-loop", line: 5, column: 3, words: ["x -> x"] },
  { name: "a loop through the chip's own output pin", source: T("  Or(a=o, b=a, out=o);"), code: "elab.comb-loop", line: 5, column: 3, words: ["o -> o"] },
  { name: "a loop between bits of one bus is still a loop", source: src("CHIP T {", "  IN a;", "  OUT o;", "  PARTS:", "  Not(in=w[1], out=w[0]);", "  Not(in=w[0], out=w[1]);", "  Nand(a=w[0], b=w[1], out=o);", "}"), code: "elab.comb-loop", line: 5, column: 3, words: ["w[0] -> w[1] -> w[0]"] },
  { name: "bits of an internal bus read but not driven", source: T("  Not16(in=true, out[0..3]=x[4..7]);", "  Not(in=x[0], out=o);"), code: "elab.undriven", line: 6, column: 10, words: ["Bit 0", "nothing drives it", "Only bits 4..7"] },
  { name: "bit past the width of an internal net", source: T("  Not(in=a, out=x);", "  Not(in=x[1], out=o);"), code: "elab.slice-range", line: 6, column: 10, words: ["only 1 bit wide", "internal net"] },
];

describe("elaboration errors: line, column, plain English", () => {
  it.each(CASES.map(c => [c.name, c] as const))("reports %s", (_name, c) => {
    const result = build(c.source);
    expect(result.machine).toBeUndefined();
    const found = errorsOf(result.diagnostics).find(d => d.code === c.code);
    expect(found, `got: ${result.diagnostics.map(d => `${d.severity}:${d.code}@${d.line}:${d.column}`).join(", ")}`).toBeDefined();
    expect([found!.line, found!.column]).toEqual([c.line, c.column]);
    expect(found!.chip).toBe("T");
    const text = `${found!.message} ${found!.hint ?? ""}`;
    for (const word of c.words ?? []) expect(text).toContain(word);
    expect(found!.hint, "every semantic error carries a hint").toBeTruthy();
  });

  it("reports several independent errors in one pass", () => {
    const source = T("  Nnad(a=a, b=a, out=x);", "  Not16(in=b, out=y);", "  Nand(a=q, b=a, out=o);");
    const codes = errorsOf(build(source).diagnostics).map(d => `${d.code}@${d.line}`);
    expect(codes).toEqual(["elab.unknown-chip@5", "elab.width-mismatch@6", "elab.undriven@7"]);
  });

  it("does not cascade: a net written by an unknown part is not reported as undriven", () => {
    const source = T("  Nnad(a=a, b=a, out=x);", "  Not(in=x, out=o);");
    expect(errorsOf(build(source).diagnostics).map(d => d.code)).toEqual(["elab.unknown-chip"]);
  });

  it("reports an output bus that is only partly driven, naming the missing bits", () => {
    const source = src("CHIP T {", "  IN a;", "  OUT o, p[4];", "  PARTS:", "  Nand(a=a, b=a, out=o);", "  Not(in=a, out=p[0]);", "  Not(in=a, out=p[2]);", "}");
    const found = errorsOf(build(source).diagnostics);
    expect(found.map(d => [d.code, d.line, d.column])).toEqual([["elab.output-undriven", 3, 10]]);
    expect(found[0].message).toContain("Bits 1, 3 of the output pin");
  });

  it("reports a bit of an OUT pin driven twice", () => {
    const source = src("CHIP T {", "  IN a;", "  OUT o[2];", "  PARTS:", "  Not(in=a, out=o[0]);", "  Not(in=a, out=o[0]);", "  Not(in=a, out=o[1]);", "}");
    const found = errorsOf(build(source).diagnostics).find(d => d.code === "elab.multiple-drivers")!;
    expect([found.line, found.column]).toEqual([6, 17]);
    expect(found.message).toContain('Bit 0 of net "o"');
    expect(found.message).toContain("Not (line 5) and Not (line 6)");
  });

  it("names the doubled bits when slices of one input pin overlap", () => {
    const source = src("CHIP T {", "  IN a[4];", "  OUT o[16];", "  PARTS:", "  Not16(in[0..3]=a, in[2..5]=a, in[6..15]=false, out=o);", "}");
    const found = errorsOf(build(source).diagnostics);
    expect(found.map(d => [d.code, d.line, d.column])).toEqual([["elab.pin-twice", 5, 21]]);
    expect(found[0].message).toBe('Bits 2..3 of pin "in" of Not16 are connected twice.');
  });

  it("says is, not are, for a single doubled wire", () => {
    const found = errorsOf(build(T("  Nand(a=a, a=sel, b=a, out=o);")).diagnostics);
    expect(found[0].message).toBe('Pin "a" of Nand is connected twice.');
  });
});

describe("elaboration warnings", () => {
  it("warns about an input that nothing reads, without failing the build", () => {
    const source = src("CHIP Mux {", "  IN a, b, sel;", "  OUT out;", "  PARTS:", "  And(a=a, b=true, out=out);", "}");
    const result = build(source);
    expect(result.machine).toBeDefined();
    // b and sel are never read.
    expect(warningsOf(result.diagnostics).map(d => [d.code, d.message, d.line, d.column])).toEqual([
      ["elab.unused-input", 'The input pin "b" is never used.', 2, 9],
      ["elab.unused-input", 'The input pin "sel" is never used.', 2, 12],
    ]);
  });

  it("warns about a net that is driven but never read", () => {
    const source = src("CHIP T {", "  IN a;", "  OUT o;", "  PARTS:", "  Not(in=a, out=o);", "  Not(in=a, out=unused);", "}");
    const result = build(source);
    expect(result.machine).toBeDefined();
    const [warning] = warningsOf(result.diagnostics);
    expect(warning).toMatchObject({ code: "elab.unused-net", line: 6, column: 17 });
    expect(warning.message).toContain('"unused"');
  });

  it("raises no warning for a clean chip and no warning for a partly used bus", () => {
    const source = src("CHIP T {", "  IN a[4];", "  OUT o;", "  PARTS:", "  Not(in=a[0], out=o);", "}");
    expect(build(source).diagnostics).toEqual([]);
  });
});

describe("slices, widths and nets: what is accepted", () => {
  it("accepts partial drives of an output bus: out[0..14] from one part and out[15] from another", () => {
    const source = src("CHIP Split {", "  IN in[16];", "  OUT out[16];", "  PARTS:", "  Not16(in=in, out[0..14]=out[0..14]);", "  Not(in=in[15], out=out[15]);", "}");
    const { machine, diagnostics } = build(source);
    expect(diagnostics).toEqual([]);
    machine!.set("in", 0b1010_0000_1111_0101);
    machine!.eval();
    expect(machine!.get("out")).toBe(0b0101_1111_0000_1010);
  });

  it("accepts a sub-bus on both sides of a connection and a bus split into two internal nets", () => {
    const source = src("CHIP Swap {", "  IN in[16];", "  OUT out[16];", "  PARTS:",
      "  Not16(in=in, out[0..7]=lo, out[8..15]=hi);",
      "  Or16(a[0..7]=hi, a[8..15]=lo, b=false, out=out);", "}");
    const { machine, diagnostics } = build(source);
    expect(diagnostics).toEqual([]);
    // Not16 gives 0xed54: low byte 0x54 goes to lo, high byte 0xed to hi. Or16 then reads hi as its
    // low byte and lo as its high byte: 0x54ed.
    machine!.set("in", 0x12ab);
    machine!.eval();
    expect(machine!.get("out")).toBe(0x54ed);
  });

  it("lets true and false take the width of the pin they feed", () => {
    const source = src("CHIP K {", "  IN a;", "  OUT hi[16], lo[16], mix[16];", "  PARTS:",
      "  Or16(a=true, b=false, out=hi);", "  Or16(a=false, b=false, out=lo);",
      "  Or16(a[0..7]=true, a[8..15]=false, b=false, out=mix);", "  Not(in=a, out=unused);", "}");
    const { machine, diagnostics } = build(source);
    expect(errorsOf(diagnostics)).toEqual([]);
    machine!.eval();
    expect([machine!.get("hi"), machine!.get("lo"), machine!.get("mix")]).toEqual([0xffff, 0, 0x00ff]);
  });

  it("infers the width of an internal net from its driver, whole or in slices", () => {
    const source = src("CHIP W {", "  IN a[16], b[16];", "  OUT o;", "  PARTS:",
      "  Add16(a=a, b=b, out=sum);",           // sum is 16 bits wide
      "  Or8Way(in=sum[4..11], out=mid);",     // a slice of an internal net
      "  Or8Way(in=sum[8..15], out=top);",
      "  Or(a=mid, b=top, out=o);", "}");
    const { machine, diagnostics } = build(source);
    expect(diagnostics).toEqual([]);
    machine!.set("a", 0x0f00); machine!.set("b", 0x0000); machine!.eval();
    expect(machine!.get("o")).toBe(1);
    machine!.set("a", 0x00f0); machine!.set("b", 0x0000); machine!.eval();
    expect(machine!.get("o")).toBe(1);
    machine!.set("a", 0x0001); machine!.eval();
    expect(machine!.get("o")).toBe(0);
  });

  it("allows an internal net to be sliced and rejects the wrong width on a slice", () => {
    const source = src("CHIP W {", "  IN a[16], b[16];", "  OUT o;", "  PARTS:", "  Add16(a=a, b=b, out=sum);", "  Or8Way(in=sum[0..6], out=o);", "}");
    const found = errorsOf(build(source).diagnostics);
    expect(found.map(d => [d.code, d.line, d.column])).toEqual([["elab.width-mismatch", 6, 10]]);
    expect(found[0].message).toContain("8 bits wide, but \"sum[0..6]\" is 7 bits wide");
  });

  it("lets an output pin fan out to several nets, and an input net feed many pins", () => {
    const source = src("CHIP F {", "  IN a;", "  OUT o, p;", "  PARTS:",
      "  Not(in=a, out=x, out=o, out=y);", "  Nand(a=x, b=y, out=p);", "}");
    const { machine, diagnostics } = build(source);
    expect(diagnostics).toEqual([]);
    machine!.set("a", 0); machine!.eval();
    expect([machine!.get("o"), machine!.get("p")]).toEqual([1, 0]);
  });

  it("lets a part read the chip's own OUT pin", () => {
    const source = src("CHIP R {", "  IN a;", "  OUT o, p;", "  PARTS:", "  Not(in=a, out=o);", "  Not(in=o, out=p);", "}");
    const { machine, diagnostics } = build(source);
    expect(diagnostics).toEqual([]);
    machine!.set("a", 1); machine!.eval();
    expect([machine!.get("o"), machine!.get("p")]).toEqual([0, 1]);
  });

  it("treats a pin named like a JavaScript property as plain data", () => {
    const source = src("CHIP Safe {", "  IN __proto__, constructor;", "  OUT toString;", "  PARTS:", "  Nand(a=__proto__, b=constructor, out=toString);", "}");
    const { machine, diagnostics } = build(source);
    expect(diagnostics).toEqual([]);
    machine!.set("__proto__", 1); machine!.set("constructor", 1); machine!.eval();
    expect(machine!.get("toString")).toBe(0);
    expect(machine!.readOutputs()).toEqual({ toString: 0 });
  });
});

describe("library resolution", () => {
  it("resolves learner chips, reference built-ins and primitives, and prefers the learner by default", () => {
    const top = src("CHIP Top {", "  IN a, b;", "  OUT o;", "  PARTS:", "  And(a=a, b=b, out=o);", "}");
    const broken = { And: src("CHIP And {", "  IN a, b;", "  OUT out;", "  PARTS:", "  Or(a=a, b=b, out=out);", "}") };
    // The learner's And (really an Or) wins by default; prefer: "builtin" uses the reference And.
    const learner = build(top, broken).machine!;
    learner.set("a", 1); learner.set("b", 0); learner.eval();
    expect(learner.get("o")).toBe(1);
    const reference = build(top, broken, {}, "builtin").machine!;
    reference.set("a", 1); reference.set("b", 0); reference.eval();
    expect(reference.get("o")).toBe(0);
  });

  it("falls back to the reference chip when the learner has none of that name, with prefer: learner", () => {
    const top = src("CHIP Top {", "  IN a, b;", "  OUT o;", "  PARTS:", "  Xor(a=a, b=b, out=o);", "}");
    expect(build(top).diagnostics).toEqual([]);
  });

  it("builds a chip from learner chips that use each other, four levels deep", () => {
    const result = build(TEST_CHIPS.Down4, TEST_CHIPS);
    expect(result.diagnostics).toEqual([]);
    // Hand count: Imply = 2 Nand, TakeBit = 2*2 + 1 = 5 Nand and 2 reference Xor, Sub4 = 4 of those;
    // Down4 adds one reference Not, four reference And and the four DFF of Delay4.
    expect(result.machine!.stats.nands).toBe(20);
    expect(result.machine!.stats.builtins).toBe(8 + 1 + 4);
    expect(result.machine!.stats.dffs).toBe(4);
    expect(result.machine!.stats.depth).toBe(4); // Down4 > Sub4 > TakeBit > Imply
  });

  it("reports the errors of a chip it uses, tagged with that chip, and says why the part cannot be built", () => {
    const learner = { Broken: src("CHIP Broken {", "  IN a;", "  OUT o;", "  PARTS:", "  Not(in=a out=o);", "}") };
    const result = build(T("  Broken(a=a, o=o);"), learner);
    expect(result.machine).toBeUndefined();
    const byChip = (name: string) => result.diagnostics.filter(d => d.chip === name);
    expect(byChip("Broken").map(d => d.code)).toEqual(["parse.expected-comma"]);
    expect(byChip("T").map(d => [d.code, d.line, d.column])).toEqual([["elab.chip-has-errors", 5, 3]]);
    expect(result.diagnostics[0].chip).toBe("T");
  });

  it("reports errors found while elaborating a used chip (not only syntax errors)", () => {
    const learner = { Bad: src("CHIP Bad {", "  IN a;", "  OUT o;", "  PARTS:", "  Not(in=missing, out=o);", "}") };
    const result = build(T("  Bad(a=a, o=o);"), learner);
    expect(result.diagnostics.filter(d => d.chip === "Bad").map(d => [d.code, d.line, d.column])).toEqual([["elab.undriven", 5, 10]]);
    expect(result.diagnostics.filter(d => d.chip === "T").map(d => d.code)).toEqual(["elab.chip-has-errors"]);
  });

  it("reports a library entry whose CHIP name differs from its key", () => {
    const learner = { Foo: "CHIP Bar { IN a; OUT o; PARTS: Not(in=a, out=o); }" };
    const result = build(T("  Foo(a=a, o=o);"), learner);
    const own = result.diagnostics.filter(d => d.chip === "Foo");
    expect(own.map(d => [d.code, d.line, d.column])).toEqual([["library.name-mismatch", 1, 6]]);
    expect(own[0].message).toContain('"Foo" contains CHIP Bar');
  });

  it("refuses to redefine the primitives, as a top chip or a library entry", () => {
    const top = build("CHIP Nand { IN a, b; OUT out; PARTS: And(a=a, b=b, out=out); }");
    expect(top.diagnostics.map(d => d.code)).toEqual(["elab.primitive-name"]);
    expect(top.diagnostics[0]).toMatchObject({ line: 1, column: 6 });
    expect(top.diagnostics[0].message).toContain("fixed primitive");
    const lib = makeLibrary({ learner: { DFF: "CHIP DFF { IN in; OUT out; PARTS: }" } });
    expect(lib.diagnostics!("DFF").map(d => d.code)).toEqual(["library.primitive-name"]);
    expect((lib.resolve("DFF") as { name: string }).name).toBe("DFF"); // still the real primitive
  });

  it("detects recursion through the library and spells the circle out", () => {
    const learner = {
      A: src("CHIP A {", "  IN a;", "  OUT o;", "  PARTS:", "  B(a=a, o=o);", "}"),
      B: src("CHIP B {", "  IN a;", "  OUT o;", "  PARTS:", "  A(a=a, o=o);", "}"),
    };
    const result = build(T("  A(a=a, o=o);"), learner);
    const circle = result.diagnostics.find(d => d.code === "elab.recursion")!;
    expect(circle.message).toContain("A -> B -> A");
    expect(circle.chip).toBe("B");
    expect([circle.line, circle.column]).toEqual([5, 3]);
  });

  it("does not mistake a library chip with the top chip's name for recursion", () => {
    // Building a draft named And while the library's other chips use the reference And.
    const learner = { Or2: src("CHIP Or2 {", "  IN a, b;", "  OUT out;", "  PARTS:", "  And(a=a, b=b, out=out);", "}") };
    const draft = src("CHIP And {", "  IN a, b;", "  OUT out;", "  PARTS:", "  Or2(a=a, b=b, out=out);", "}");
    expect(build(draft, learner).diagnostics).toEqual([]);
  });

  it("offers library names as suggestions", () => {
    const result = build(T("  Sub44(a=a, o=o);"), TEST_CHIPS);
    expect(errorsOf(result.diagnostics)[0].hint).toContain('"Sub4"');
  });
});

describe("loops are per pin pair, not per chip", () => {
  it("accepts a DFF feeding back into its own input", () => {
    const source = src("CHIP T {", "  IN a;", "  OUT o;", "  PARTS:", "  Xor(a=a, b=o, out=next);", "  DFF(in=next, out=o);", "}");
    expect(build(source).diagnostics).toEqual([]);
  });

  it("accepts a RAM whose out feeds back to its own in (reads follow the address, writes are clocked)", () => {
    const source = src("CHIP T {", "  IN load, address[3];", "  OUT out[16];", "  PARTS:", "  Inc16(in=out, out=next);", "  RAM8(in=next, load=load, address=address, out=out);", "}");
    expect(build(source).diagnostics).toEqual([]);
  });

  it("rejects a RAM whose address is computed from its own out", () => {
    const source = src("CHIP T {", "  IN load;", "  OUT out[16];", "  PARTS:", "  RAM8(in=out, load=load, address=out[0..2], out=out);", "}");
    const found = errorsOf(build(source).diagnostics);
    expect(found.map(d => d.code)).toEqual(["elab.comb-loop"]);
    expect(found[0].message).toContain("out[0] -> out[0]");
  });

  it("uses the dependency map of a learner chip, so a chip with registered outputs breaks a loop", () => {
    // Reg's out depends on no input, so a loop through it is fine; Pass's out depends on in.
    const learner = {
      Reg: src("CHIP Reg {", "  IN in;", "  OUT out;", "  PARTS:", "  DFF(in=in, out=out);", "}"),
      Pass: src("CHIP Pass {", "  IN in;", "  OUT out;", "  PARTS:", "  Not(in=in, out=m);", "  Not(in=m, out=out);", "}"),
    };
    const viaReg = src("CHIP Loop {", "  IN a;", "  OUT o;", "  PARTS:", "  Reg(in=x, out=y);", "  Xor(a=y, b=a, out=x);", "  Pass(in=y, out=o);", "}");
    expect(build(viaReg, learner).diagnostics).toEqual([]);
    const viaPass = src("CHIP Loop {", "  IN a;", "  OUT o;", "  PARTS:", "  Pass(in=x, out=y);", "  Xor(a=y, b=a, out=x);", "  Not(in=y, out=o);", "}");
    const found = errorsOf(build(viaPass, learner).diagnostics);
    expect(found.map(d => d.code)).toEqual(["elab.comb-loop"]);
    expect(found[0].message).toContain("y -> x -> y");
  });

  it("derives per-output dependencies: a chip may feed one output back into an input that only drives another output", () => {
    // Split has out1 = a and out2 = b (independent). Feeding out1 back into b is not a loop.
    const learner = {
      Split: src("CHIP Split {", "  IN a, b;", "  OUT out1, out2;", "  PARTS:", "  And(a=a, b=true, out=out1);", "  And(a=b, b=true, out=out2);", "}"),
    };
    const ok = src("CHIP T {", "  IN a;", "  OUT o;", "  PARTS:", "  Split(a=a, b=y, out1=y, out2=o);", "}");
    expect(build(ok, learner).diagnostics).toEqual([]);
    const loop = src("CHIP T {", "  IN a;", "  OUT o;", "  PARTS:", "  Split(a=y, b=a, out1=y, out2=o);", "}");
    expect(errorsOf(build(loop, learner).diagnostics).map(d => d.code)).toEqual(["elab.comb-loop"]);
  });

  it("does not report a loop for bits of one bus wired in a chain (ripple carry)", () => {
    const source = src("CHIP Ripple {", "  IN a[4];", "  OUT o[4];", "  PARTS:",
      "  Or(a=a[0], b=false, out=c[0]);", "  Or(a=c[0], b=a[1], out=c[1]);", "  Or(a=c[1], b=a[2], out=c[2]);", "  Or(a=c[2], b=a[3], out=c[3]);",
      "  Or16(a[0..3]=c, a[4..15]=false, b=false, out[0..3]=o);", "}");
    expect(errorsOf(build(source).diagnostics)).toEqual([]);
  });

  it("derives the dependency map of a learner chip from its parts", () => {
    const lib = makeLibrary({ learner: TEST_CHIPS });
    // Combinational: every output reads the inputs that reach it through gates.
    expect(describeChip("Guard", lib)!.comb).toEqual({ out: ["a", "b", "en"] });
    expect(describeChip("Sub4", lib)!.comb).toEqual({ out: ["a", "b", "bin"], bout: ["a", "b", "bin"] });
    expect(describeChip("Order", lib)!.comb).toEqual({ over: ["a", "b"], under: ["a", "b"] });
    // Sequential: a flip-flop's output waits for the clock, so Sticky and the counter read no input combinationally.
    expect(describeChip("Sticky", lib)!.comb).toEqual({ out: [] });
    expect(describeChip("Down4", lib)!.comb).toEqual({ out: [] });
    expect(describeChip("Sticky", lib)!.clocked).toBe(true);
    expect(describeChip("Guard", lib)!.clocked).toBe(false);
  });

  it("derives the dependency map per output bit group: a bus output depends on the inputs that reach any of its bits", () => {
    const learner = {
      Half: src("CHIP Half {", "  IN lo[8], hi[8];", "  OUT out[16];", "  PARTS:", "  Or8Way(in=lo, out=out[0]);", "  Or8Way(in=hi, out=out[8]);", "  And(a=false, b=false, out=out[1]);", "  And(a=false, b=false, out=out[2]);", "  And(a=false, b=false, out=out[3]);",
        "  And(a=false, b=false, out=out[4]);", "  And(a=false, b=false, out=out[5]);", "  And(a=false, b=false, out=out[6]);", "  And(a=false, b=false, out=out[7]);",
        "  And(a=false, b=false, out=out[9]);", "  And(a=false, b=false, out=out[10]);", "  And(a=false, b=false, out=out[11]);", "  And(a=false, b=false, out=out[12]);", "  And(a=false, b=false, out=out[13]);", "  And(a=false, b=false, out=out[14]);", "  And(a=false, b=false, out=out[15]);", "}"),
    };
    expect(describeChip("Half", makeLibrary({ learner }))!.comb).toEqual({ out: ["lo", "hi"] });
  });
});

describe("caps", () => {
  it("rejects a chip with more than 512 parts, pointing at the first one over the limit", () => {
    const parts = Array.from({ length: 513 }, (_, i) => `  Not(in=a, out=n${i});`);
    const found = errorsOf(build(T(...parts)).diagnostics);
    expect(found[0]).toMatchObject({ code: "elab.too-many-parts", line: 5 + 512, column: 3 });
    expect(found[0].message).toContain("513 parts");
    // Exactly 512 parts is allowed.
    const ok = Array.from({ length: 511 }, (_, i) => `  Not(in=a, out=n${i});`);
    expect(errorsOf(build(T(...ok, "  Nand(a=a, b=a, out=o);")).diagnostics)).toEqual([]);
  });

  it("honours a configured part limit", () => {
    const found = errorsOf(build(T("  Not(in=a, out=x);", "  Not(in=a, out=y);", "  Nand(a=x, b=y, out=o);"), {}, { maxParts: 2 }).diagnostics);
    expect(found[0]).toMatchObject({ code: "elab.too-many-parts", line: 7, column: 3 });
  });

  it("rejects a hierarchy deeper than 32 learner chips and accepts exactly 32", () => {
    const chain = (levels: number): Record<string, string> => {
      const learner: Record<string, string> = { L0: src("CHIP L0 {", "  IN a;", "  OUT o;", "  PARTS:", "  Not(in=a, out=o);", "}") };
      for (let i = 1; i < levels; i++) learner[`L${i}`] = src(`CHIP L${i} {`, "  IN a;", "  OUT o;", "  PARTS:", `  L${i - 1}(a=a, o=o);`, "}");
      return learner;
    };
    const top = (levels: number) => src("CHIP Top {", "  IN a;", "  OUT o;", "  PARTS:", `  L${levels - 1}(a=a, o=o);`, "}");
    // L0..L30 is 31 chips, plus the top chip = 32 levels: allowed.
    expect(errorsOf(build(top(31), chain(31)).diagnostics)).toEqual([]);
    const tooDeep = errorsOf(build(top(32), chain(32)).diagnostics);
    expect(tooDeep.find(d => d.code === "elab.too-deep")?.message).toContain("more than 32 levels");
  });

  it("rejects a design that expands to too many gates, without flattening it first", () => {
    const learner: Record<string, string> = { D0: src("CHIP D0 {", "  IN a;", "  OUT o;", "  PARTS:", "  Not(in=a, out=o);", "}") };
    for (let i = 1; i <= 12; i++) learner[`D${i}`] = src(`CHIP D${i} {`, "  IN a;", "  OUT o;", "  PARTS:", `  D${i - 1}(a=a, o=m);`, `  D${i - 1}(a=m, o=o);`, "}");
    // D12 holds 2^12 = 4096 Not parts (builtins). Cap it at 1000.
    const top = src("CHIP Top {", "  IN a;", "  OUT o;", "  PARTS:", "  D12(a=a, o=o);", "}");
    const found = errorsOf(build(top, learner, { maxGates: 1000 }).diagnostics);
    expect(found.some(d => d.code === "elab.too-big")).toBe(true);
    expect(found.find(d => d.code === "elab.too-big")!.message).toContain("1,000");
    // With the default cap the same design builds.
    expect(errorsOf(build(top, learner).diagnostics)).toEqual([]);
  });

  it("rejects source over the size cap through Machine.build", () => {
    const result = build(" ".repeat(70000));
    expect(result.diagnostics[0].code).toBe("parse.too-large");
  });
});
