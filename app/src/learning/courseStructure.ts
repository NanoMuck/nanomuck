import { ROADMAP } from "./roadmap";

export interface CourseBrief {
  number: number;
  prerequisites: string;
  deliverable: string;
  checkpoints: string[];
  reflection: string;
}
/** Original teaching briefs. Official tests/tools are not replaced by the local scalar engine. */
export const COURSE_BRIEFS: CourseBrief[] = [
  { number: 1, prerequisites: "Start here: binary values, input/output pins and a truth table. No programming experience required.",
    deliverable: "Your gate implementations, test outcomes and one annotated failing case you repaired.",
    checkpoints: ["Predict outputs before toggling inputs.", "Build and test NOT, AND, OR and XOR using earlier chips.", "Test selection and bus behavior with the official project tools; local scalar passes cover only the local exercises."],
    reflection: "Why does testing a one-bit gate not establish that its bus version works?" },
  { number: 2, prerequisites: "Project 1: Boolean gates and selectors.",
    deliverable: "Arithmetic chips and an ALU implementation with recorded boundary-case tests.",
    checkpoints: ["Explain sum and carry independently with the local half-adder exercise.", "Test multi-bit addition, carry propagation and wraparound in the official tools.", "Check ALU control combinations and flags against the project specification."],
    reflection: "Which patterns would reveal a broken carry chain?" },
  { number: 3, prerequisites: "Projects 1–2; distinguish a value from a value remembered over time.",
    deliverable: "Clocked storage, RAM and a program counter with tick/tock test evidence.",
    checkpoints: ["Predict state before and after a clock transition.", "Test load, hold and address selection.", "Check counter reset and control priorities with the official sequential simulator."],
    reflection: "Why can't a combinational truth table prove a memory cell works?" },
  { number: 4, prerequisites: "Binary arithmetic; read the official Hack instruction and memory-map specification.",
    deliverable: "Small assembly programs plus execution traces and input/output observations.",
    checkpoints: ["Trace instructions and register changes by hand.", "Test arithmetic and loop termination in the CPU emulator.", "Exercise the specified screen/keyboard behavior without guessing memory addresses."],
    reflection: "What evidence distinguishes the intended algorithm from a program that merely halts?" },
  { number: 5, prerequisites: "Projects 1–4; tested ALU, storage and machine instructions.",
    deliverable: "Integrated CPU, memory and computer designs with subsystem and program tests.",
    checkpoints: ["Test CPU and memory interfaces separately.", "Trace instruction fetch, execution and next-address selection.", "Run known programs on the assembled computer using the official tools."],
    reflection: "How would you isolate a fault between the CPU and memory interface?" },
  { number: 6, prerequisites: "Project 4 assembly semantics and basic file/string programming.",
    deliverable: "An assembler and reproducible assembly-to-binary comparison results.",
    checkpoints: ["Parse instructions and reject malformed input with a location.", "Resolve symbols consistently, including forward references.", "Compare emitted machine code against official reference output."],
    reflection: "Which tests distinguish a parser error from a symbol-resolution error?" },
  { number: 7, prerequisites: "Projects 4 and 6; choose an implementation language you can test.",
    deliverable: "A VM translator for stack arithmetic and memory access, with behavioral tests.",
    checkpoints: ["State the stack invariant before implementing commands.", "Test arithmetic and each supported memory segment.", "Run translated programs and compare final state, not only generated text."],
    reflection: "Why can two different assembly sequences implement the same VM command?" },
  { number: 8, prerequisites: "Project 7 with passing stack and memory tests.",
    deliverable: "Function-aware VM translation with control-flow and calling-convention tests.",
    checkpoints: ["Test labels and branches within their proper scope.", "Trace saved state through calls and returns.", "Test nested calls and startup behavior against the official specification."],
    reflection: "Which state must survive a nested function call?" },
  { number: 9, prerequisites: "Read the official Jack language guide; use a working reference compiler/runtime.",
    deliverable: "An original Jack program with a short user guide and behavioral test scenarios.",
    checkpoints: ["Build a small working program before adding features.", "Handle input and object lifetime deliberately.", "Run ordinary and edge-case scenarios and record what the user observes."],
    reflection: "How would someone else reproduce your program's expected behavior?" },
  { number: 10, prerequisites: "Project 9 language familiarity and basic parsing concepts.",
    deliverable: "A tokenizer and syntax analyzer with structured output and comparison evidence.",
    checkpoints: ["Test tokens, comments and string handling independently.", "Parse expressions and nested statements.", "Compare structured output to the official test expectations."],
    reflection: "What makes a token boundary different from a grammar rule?" },
  { number: 11, prerequisites: "Projects 7–8 VM semantics and Project 10 parsing.",
    deliverable: "A compiler that emits VM code, with end-to-end program behavior evidence.",
    checkpoints: ["Test scope and variable resolution.", "Compile expressions, branches and subroutine calls.", "Run compiled programs and check behavior against the intended source program."],
    reflection: "Where would you inspect a program that parses correctly but computes incorrectly?" },
  { number: 12, prerequisites: "Projects 9–11; understand the official runtime interfaces.",
    deliverable: "An OS library with API tests and a final runnable program package.",
    checkpoints: ["Test each library interface separately.", "Check memory lifecycle and boundary cases.", "Run integrated programs with your library and document remaining limitations."],
    reflection: "Which contracts must be stable for an application to run on your runtime?" },
];

export function courseBrief(number: number): CourseBrief {
  const brief = COURSE_BRIEFS.find(entry => entry.number === number);
  if (!brief) throw new Error(`Unknown course module: ${number}`);
  return brief;
}
export function courseSupport(number: number): string {
  const project = ROADMAP.find(entry => entry.number === number);
  return project?.localLessons.length
    ? "Partial local support: the listed scalar gate exercises run here. Complete project assessment requires the official tools."
    : "Official tools required: this module is not implemented in NanoMuck's local learning engine.";
}
