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
    ["missing output driver", "CHIP Bad { IN a,b; OUT out; PARTS: }", /^Nothing drives out yet\. Connect it to the output of a gate\.$/],
    ["unknown net", one.replace("a=a", "a=unknown"), /^Line 1: There is no wire called unknown\. Use an input \(a, b\) or a wire that the output of a gate drives\./],
    ["unknown chip", one.replace("Nand(", "Mystery("), /^Line 1: There is no chip called Mystery here\. You can use Nand\.$/],
    ["unknown pin", one.replace("a=a", "oops=a"), /^Line 1: Nand has the pins a, b and out\. There is no pin oops\.$/],
    ["missing pin", one.replace("a=a, ", ""), /^Line 1: Connect the pin a of Nand too/],
    ["duplicate connection", one.replace("a=a", "a=a, a=b"), /twice/],
    ["duplicate drivers", one.replace("}", "Nand(a=a,b=b,out=out); }"), /^Line 1: Two outputs drive out\./],
    ["driving an input", one.replace("out=out", "out=a"), /^Line 1: a is an input of Probe\./],
    ["driving a constant", one.replace("out=out", "out=true"), /^Line 1: true is a fixed value\./],
    ["feedback", one.replace("a=a", "a=out"), /circle/],
    ["bus unsupported", one.replace("IN a", "IN a[16]"), /^Line 1: The sign "\[" cannot be used here/],
    ["syntax", one.replace("PARTS:", "PARTS"), /^Line 1: A ":" is missing before Nand\.$/],
    ["trailing input", one + " rubbish", /^Line 1: There is more text after the last "}"/],
    ["duplicate interface", one.replace("IN a, b", "IN a, a"), /^Line 1: The name a stands twice/],
  ])("rejects %s", (_label, source, error) => expect(() => evaluateChip(source, { a: 0, b: 0 })).toThrow(error));
  it.each<[string, string, string]>([
    ["a ; behind a gate", "out=out);", "out=out)"],
    ["a ) behind the pins", "out=out);", "out=out"],
    ["a , between two pins on two lines", "b=in,", "b=in"],
  ])("names the line where %s is missing, not the line after it", (_what, whole, without) => {
    const lines = ["CHIP Not {", "    IN in;", "    OUT out;", "    PARTS:", "    // a note", "", "    Nand(a=in, b=in,", "      out=out);", "}", ""].join("\n");
    expect(lines).toContain(whole);
    const at = lines.slice(0, lines.indexOf(whole)).split("\n").length, sign = whole.slice(without.length, without.length + 1);
    expect(() => parseChip(lines.replace(whole, without))).toThrow(`A "${sign}" is missing at the end of line ${at}.`);
  });
  it.each([
    ["IN a, b;", "IN a b;", 'Line 1: A "," or ";" is missing before b.'],
    ["IN a, b;", "IN a, b\n", 'A ";" is missing at the end of line 1.'],
    ["IN a, b;", "IN a, b,", "Line 1: A name is missing before OUT."],
    ["a=a, b=b", "a=a b=b", 'Line 1: A "," is missing before b.'],
    ["out=out);", "out=out;", 'Line 1: A ")" is missing before ";".'],
    ["a=a,", "a=,", 'Line 1: A name is missing before ",".'],
    ["a=a,", "a,", 'Line 1: A "=" is missing before ",".'],
    ["PARTS:", "parts:", "Line 1: Write PARTS here, not parts."],
    ["out=out); }", "out=out);", 'Line 1: The "}" at the end is missing.'],
    ["out=out); }", "out=out);; }", 'Line 1: The ";" does not belong here. A gate begins with its name, as in Nand(a=a, b=b, out=out);'],
    ["a=a,", "a=a, a=b,", "Line 1: The pin a of Nand is connected twice."],
  ])("says for %s written as %s what to do", (right, wrong, message) => {
    expect(one).toContain(right);
    expect(() => parseChip(one.replace(right, wrong))).toThrow(new LearningError(message));
  });
  it("says what to do with an empty text, a number and a sign of another language", () => {
    expect(() => parseChip(" \n// a note\n")).toThrow(new LearningError("Line 1: The text is empty. A gate begins with CHIP and its name."));
    expect(() => parseChip(one.replace("b=b", "\nb=0"))).toThrow(new LearningError("Line 2: A name cannot begin with a number. For a fixed 0 write false, for a fixed 1 write true."));
    expect(() => parseChip(one.replace("b=b", "b=b+a"))).toThrow(new LearningError('Line 1: The sign "+" cannot be used here. A name has letters, numbers and _ only.'));
    expect(() => parseChip(one.replace("IN a", "IN true"))).toThrow(new LearningError("Line 1: true is a fixed value and cannot be the name of a pin."));
  });
  it("says in plain words how a gate's name is written", () => {
    const with_ = (type: string, library = {}) => () => evaluateChip(one.replace("Nand(", `${type}(`), { a: 0, b: 0 }, library);
    expect(with_("nand")).toThrow("Line 1: Write Nand with a capital N, not nand.");
    expect(with_("NAND")).toThrow("Line 1: Write Nand, not NAND. Capital and small letters count.");
    const adder = { HalfAdder: one.replace("Probe", "HalfAdder"), Not: one.replace("Probe", "Not") };
    expect(with_("halfAdder", adder)).toThrow("Write HalfAdder with a capital H, not halfAdder.");
    expect(with_("halfadder", adder)).toThrow("Write HalfAdder, not halfadder. Capital and small letters count.");
    expect(with_("Or", adder)).toThrow("There is no chip called Or here. You can use Nand, HalfAdder and Not.");
  });
  it("names the line of the gate, and the chip when the mistake is in an earlier one", () => {
    expect(() => evaluateChip("CHIP Not {\n IN in;\n OUT out;\n PARTS:\n Nand(a=in, x=in, out=out);\n}", { in: 0 })).toThrow("Line 5: Nand has the pins a, b and out. There is no pin x.");
    const wrap = "CHIP Top { IN a,b; OUT out; PARTS: Probe(a=a,b=b,out=out); }";
    expect(() => evaluateChip(wrap, { a: 0, b: 0 }, { Probe: "CHIP Probe { IN a,b; OUT out; PARTS: }" })).toThrow("In your chip Probe: Nothing drives out yet. Connect it to the output of a gate.");
    expect(() => evaluateChip(wrap, { a: 0, b: 0 }, { Probe: one.replace("b=b", "c=b") })).toThrow("In your chip Probe, line 1: Nand has the pins a, b and out. There is no pin c.");
  });
  it("says that gates inside gates go too deep, which is not a gate that uses itself", () => {
    const library = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`L${i}`, `CHIP L${i} { IN a,b; OUT out; PARTS: ${i === 39 ? "Nand" : `L${i + 1}`}(a=a,b=b,out=out); }`]));
    expect(() => evaluateChip("CHIP Top { IN a,b; OUT out; PARTS: L0(a=a,b=b,out=out); }", { a: 0, b: 0 }, library)).toThrow(/^(?!.*use itself).*more than 32 gates inside each other/);
  });
  it("rejects errors in unused logic too", () => {
    expect(() => evaluateChip(one.replace("}", "Nand(a=missing,b=b,out=unused); }"), { a: 1, b: 1 })).toThrow(/no wire called missing/);
  });
  it("rejects absent, extra and nonbinary inputs", () => {
    expect(() => evaluateChip(one, { a: 1 })).toThrow(/needs a 0 or 1/);
    expect(() => evaluateChip(one, { a: 1, b: 0, extra: 0 })).toThrow(/unknown input/);
    expect(() => evaluateChip(one, { a: 2 as 1, b: 0 })).toThrow(LearningError);
  });
  it("rejects recursive hierarchy, library name mismatch and primitive override", () => {
    const recursive = "CHIP Recursive { IN a,b; OUT out; PARTS: Recursive(a=a,b=b,out=out); }";
    expect(() => evaluateChip(recursive, { a: 0, b: 0 })).toThrow("Line 1: A gate cannot use itself. Build Recursive from other gates.");
    expect(() => evaluateChip(one.replace("Nand(", "Other("), { a: 0, b: 0 }, { Other: one })).toThrow(/names must match/);
    expect(() => evaluateChip(one.replace("Probe", "Nand"), { a: 0, b: 0 })).toThrow(/Nand is built in/);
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
    expect(() => verifyTruthTable(one, { inputs: ["different"], outputs: ["out"], expected: () => ({ out: 0 }) })).toThrow(/Leave the lines IN and OUT/);
    expect(() => verifyTruthTable(one, { inputs: ["a", "b"], outputs: ["out"], expected: () => ({}) })).toThrow(/must be 0 or 1/);
  });
});
