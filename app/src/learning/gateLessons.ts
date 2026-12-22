import type { Pins, TruthSpec } from "./nandCore";

export interface GateLesson extends TruthSpec {
  id: string; title: string; goal: string; concept: string; starter: string;
  hints: string[]; prerequisites: string[];
}
const starter = (name: string, inputs: string[], outputs: string[]) => `// Your circuit goes in PARTS. Every output needs a driver.\nCHIP ${name} {\n    IN ${inputs.join(", ")};\n    OUT ${outputs.join(", ")};\n    PARTS:\n    // Connect Nand gates or your earlier chips here.\n}\n`;
function lesson(id: string, name: string, title: string, goal: string, concept: string, inputs: string[], outputs: string[], prerequisites: string[], hints: string[], expected: (inputs: Pins) => Pins): GateLesson {
  return { id, title, goal, concept, inputs, outputs, prerequisites, hints, expected, starter: starter(name, inputs, outputs) };
}

/** Original prompts and behavior specifications; no completed course answer HDL. */
export const gateLessons: GateLesson[] = [
  lesson("not", "Not", "Turn a bit upside down", "Produce 1 for input 0, and 0 for input 1.", "A wire carries one of two values. A gate transforms its inputs; it does not change them.", ["in"], ["out"], [], ["Try both input values in the NAND explorer first.", "A gate may receive the same wire on more than one input.", "Ask which NAND input pairs give the opposite of your input."], input => ({ out: input.in ? 0 : 1 })),
  lesson("and", "And", "Require both switches", "Set out only when both a and b are 1.", "The truth table is a complete specification of a small combinational circuit—not just a few examples.", ["a", "b"], ["out"], ["not"], ["Compare the required table with NAND's table.", "You can reuse your earlier chip by its CHIP name.", "Give intermediate wires names so you can inspect them in the trace."], input => ({ out: input.a && input.b ? 1 : 0 })),
  lesson("or", "Or", "Accept either switch", "Set out if a, b, or both are 1.", "Two circuits may behave identically even if their internal wiring differs. Test behavior rather than memorizing a drawing.", ["a", "b"], ["out"], ["not", "and"], ["The only zero row has two zero inputs.", "Explore what happens if each input is inverted before combining them.", "Use the trace to spot the first wire that differs from your prediction."], input => ({ out: input.a || input.b ? 1 : 0 })),
  lesson("xor", "Xor", "Detect a disagreement", "Set out only when a and b differ.", "Exclusive OR distinguishes one active input from two. It is useful in parity and arithmetic.", ["a", "b"], ["out"], ["not", "and", "or"], ["Write down the two rows which should produce 1.", "Think in terms of either input being active but not both.", "Combine tested smaller chips; check all four rows, not just one."], input => ({ out: input.a !== input.b ? 1 : 0 })),
  lesson("mux", "Mux", "Choose a signal", "Output a when sel is 0; output b when sel is 1.", "A multiplexer chooses a data path. The selector is a control signal, not an extra data bit.", ["a", "b", "sel"], ["out"], ["not", "and", "or"], ["Split the table into sel=0 and sel=1 groups.", "Make one path active for each selector state.", "Try a=b too; selection must not change that value."], input => ({ out: input.sel ? input.b : input.a })),
  lesson("half-adder", "HalfAdder", "Add two one-bit numbers", "Represent a+b using sum (low bit) and carry (high bit).", "Binary addition needs another bit when 1+1 makes 2. Decimal 2 is binary 10: carry=1, sum=0.", ["a", "b"], ["sum", "carry"], ["and", "xor"], ["List 0+0, 0+1, 1+0 and 1+1.", "Match each output column to a gate behavior you have already tested.", "Two part outputs can independently drive sum and carry."], input => ({ sum: input.a !== input.b ? 1 : 0, carry: input.a && input.b ? 1 : 0 })),
];

export const nandIntroduction: GateLesson = {
  id: "nand", title: "Meet the NAND gate", goal: "Toggle a and b. Predict out before you check it.",
  concept: "NAND means NOT-AND: only the 1,1 pair produces 0. It is the fixed building block in this lab. Gate traces show actual evaluation, not physical timing.",
  inputs: ["a", "b"], outputs: ["out"], prerequisites: [],
  starter: "CHIP NandExplorer {\n    IN a, b;\n    OUT out;\n    PARTS:\n    Nand(a=a, b=b, out=out);\n}\n",
  hints: ["A connection reads childPin=parentWire.", "out=out connects the part's output to the chip's output."],
  expected: input => ({ out: input.a && input.b ? 0 : 1 }),
};
