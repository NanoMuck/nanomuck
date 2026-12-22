import { describe, expect, it } from "vitest";
import { evaluateChip, LearningError, parseChip, verifyTruthTable } from "./nandCore";
const one = "CHIP Probe { IN a, b; OUT out; PARTS: Nand(a=a, b=b, out=out); }";
describe("bounded original NAND learning engine", () => {
  it("parses comments without treating their punctuation as logic", () => {
    expect(parseChip(`// []\n${one.replace("PARTS:", "PARTS: /* ignored [] */")}`).parts).toEqual([{ type: "Nand", connections: { a: "a", b: "b", out: "out" } }]);
  });
  it("evaluates the primitive on all inputs and records real gate trace", () => {
    const checked = verifyTruthTable(one, { inputs: ["a", "b"], outputs: ["out"], expected: pins => ({ out: pins.a && pins.b ? 0 : 1 }) });
    expect(checked.passed).toBe(true); expect(checked.cases).toHaveLength(4);
    expect(evaluateChip(one, { a: 1, b: 1 }).trace).toEqual([{ id: "Probe/0:Nand", chip: "Nand", inputs: { a: 1, b: 1 }, outputs: { out: 0 }, connections: { a: "Probe/a", b: "Probe/b", out: "Probe/out" } }]);
  });
  it("reports behavioral counterexamples without pretending they passed", () => {
    const result = verifyTruthTable(one, { inputs: ["a", "b"], outputs: ["out"], expected: () => ({ out: 0 }) });
    expect(result.passed).toBe(false); expect(result.cases.filter(row => !row.passed)).toHaveLength(3);
  });
  it("resolves forward nets and observes every instance", () => {
    const source = "CHIP Forward { IN a,b; OUT out; PARTS: Nand(a=mid,b=b,out=out); Nand(a=a,b=b,out=mid); }";
    expect(evaluateChip(source, { a: 1, b: 1 })).toMatchObject({ outputs: { out: 1 }, signals: { mid: 0 } });
    expect(evaluateChip(source, { a: 1, b: 1 }).trace.map(item => item.id)).toEqual(["Forward/1:Nand", "Forward/0:Nand"]);
    const trace = evaluateChip(source, { a: 1, b: 1 }).trace;
    expect(trace[0].connections.out).toBe(trace[1].connections.a);
  });
  it("uses explicitly supplied learner dependencies with hierarchical traces", () => {
    const source = "CHIP Wrapper { IN a,b; OUT out; PARTS: Probe(a=a,b=b,out=out); }";
    expect(evaluateChip(source, { a: 1, b: 0 }, { Probe: one }).trace[0].id).toBe("Wrapper/0:Probe/0:Nand");
    expect(evaluateChip(source, { a: 1, b: 0 }, { Probe: one }).trace[0].connections).toEqual({ a: "Wrapper/a", b: "Wrapper/b", out: "Wrapper/out" });
  });
  it("supports constants", () => {
    expect(evaluateChip(one.replace("b=b", "b=false"), { a: 1, b: 1 }).outputs.out).toBe(1);
  });
  it.each([
    ["missing output driver", "CHIP Bad { IN a,b; OUT out; PARTS: }", /undriven/],
    ["unknown net", one.replace("a=a", "a=unknown"), /undriven/],
    ["unknown chip", one.replace("Nand(", "Mystery("), /Unknown chip/],
    ["unknown pin", one.replace("a=a", "oops=a"), /unknown pin/],
    ["missing pin", one.replace("a=a, ", ""), /connect pin/],
    ["duplicate connection", one.replace("a=a", "a=a, a=b"), /twice/],
    ["duplicate drivers", one.replace("}", "Nand(a=a,b=b,out=out); }"), /multiple drivers/],
    ["driving an input", one.replace("out=out", "out=a"), /drives an input/],
    ["driving a constant", one.replace("out=out", "out=true"), /constant/],
    ["feedback", one.replace("a=a", "a=out"), /feedback/],
    ["bus unsupported", one.replace("IN a", "IN a[16]"), /scalar/],
    ["syntax", one.replace("PARTS:", "PARTS"), /Line 1/],
    ["trailing input", one + " rubbish", /Unexpected/],
    ["duplicate interface", one.replace("IN a, b", "IN a, a"), /unique/],
  ])("rejects %s", (_label, source, error) => expect(() => evaluateChip(source, { a: 0, b: 0 })).toThrow(error));
  it("rejects errors in unused logic too", () => {
    expect(() => evaluateChip(one.replace("}", "Nand(a=missing,b=b,out=unused); }"), { a: 1, b: 1 })).toThrow(/undriven/);
  });
  it("rejects absent, extra and nonbinary inputs", () => {
    expect(() => evaluateChip(one, { a: 1 })).toThrow(/needs a 0 or 1/);
    expect(() => evaluateChip(one, { a: 1, b: 0, extra: 0 })).toThrow(/unknown input/);
    expect(() => evaluateChip(one, { a: 2 as 1, b: 0 })).toThrow(LearningError);
  });
  it("rejects recursive hierarchy, library name mismatch and primitive override", () => {
    const recursive = "CHIP Recursive { IN a,b; OUT out; PARTS: Recursive(a=a,b=b,out=out); }";
    expect(() => evaluateChip(recursive, { a: 0, b: 0 })).toThrow(/Recursive/);
    expect(() => evaluateChip(one.replace("Nand(", "Other("), { a: 0, b: 0 }, { Other: one })).toThrow(/names must match/);
    expect(() => evaluateChip(one.replace("Probe", "Nand"), { a: 0, b: 0 })).toThrow(/fixed primitive/);
  });
  it("handles special JS property names as data, never object prototypes", () => {
    const source = "CHIP Safe { IN __proto__, constructor; OUT toString; PARTS: Nand(a=__proto__,b=constructor,out=toString); }";
    const inputs = Object.fromEntries([["__proto__", 1], ["constructor", 1]]) as { [pin: string]: 0 | 1 };
    expect(evaluateChip(source, inputs).outputs.toString).toBe(0);
  });
  it("bounds source, parts, library and truth-table work", () => {
    expect(() => parseChip(" ".repeat(65537))).toThrow(/64 KiB/);
    expect(() => parseChip(`CHIP Big { IN a,b; OUT out; PARTS: ${"Nand(a=a,b=b,out=out);".repeat(257)} }`)).toThrow(/256/);
    expect(() => evaluateChip(one, { a: 0, b: 0 }, Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`Chip${i}`, one])))).toThrow(/64 chips/);
    expect(() => verifyTruthTable(one, { inputs: Array.from({ length: 9 }, (_, i) => `i${i}`), outputs: ["out"], expected: () => ({ out: 0 }) })).toThrow(/eight/);
  });
  it("bounds expanded primitive work even for a small hierarchical source", () => {
    const library: Record<string, string> = { Layer0: one.replace("Probe", "Layer0") };
    for (let level = 1; level <= 12; level++) library[`Layer${level}`] = `CHIP Layer${level} { IN a,b; OUT out; PARTS: Layer${level - 1}(a=a,b=b,out=mid); Layer${level - 1}(a=mid,b=b,out=out); }`;
    expect(() => evaluateChip("CHIP Bounded { IN a,b; OUT out; PARTS: Layer12(a=a,b=b,out=out); }", { a: 1, b: 1 }, library)).toThrow(/2048 primitive/);
  });
  it("requires matching exercise interfaces and valid expected bits", () => {
    expect(() => verifyTruthTable(one, { inputs: ["different"], outputs: ["out"], expected: () => ({ out: 0 }) })).toThrow(/lesson interface/);
    expect(() => verifyTruthTable(one, { inputs: ["a", "b"], outputs: ["out"], expected: () => ({}) })).toThrow(/must be 0 or 1/);
  });
});
