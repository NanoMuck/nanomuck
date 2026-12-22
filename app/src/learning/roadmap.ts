// The whole build-a-computer journey in twelve projects, in NanoMuck's own words. Only the
// small combinational labs run in the local engine; every other project points to the official
// course tools, which are linked, never copied.

export const OFFICIAL_SITE = "https://www.nand2tetris.org/";
export const OFFICIAL_WEB_IDE = "https://nand2tetris.github.io/web-ide/";
export const OFFICIAL_LICENSE = "https://www.nand2tetris.org/license";

export interface RoadmapProject {
  number: number;
  title: string;
  /** What the learner builds, in one or two sentences. */
  builds: string;
  /** Why it matters for the next step. */
  why: string;
  /** Lesson ids that run in NanoMuck's local engine (empty: official tools only). */
  localLessons: string[];
  /** What the local engine does not cover for this project. */
  officialFor: string;
}

export const ROADMAP: RoadmapProject[] = [
  { number: 1, title: "Logic gates from NAND",
    builds: "Every basic gate (NOT, AND, OR, XOR, a selector) wired only from NAND gates.",
    why: "Shows that one tiny gate is enough to build any logic at all.",
    localLessons: ["nand", "not", "and", "or", "xor", "mux"],
    officialFor: "multi-bit (bus) versions of the gates, demultiplexers and the course's test scripts" },
  { number: 2, title: "Arithmetic",
    builds: "Adders that add bits and whole numbers, and an arithmetic-logic unit that also compares and negates.",
    why: "The ALU is the part of a processor that actually computes.",
    localLessons: ["half-adder"],
    officialFor: "full adders on buses, the incrementer and the ALU" },
  { number: 3, title: "Memory",
    builds: "A one-bit memory cell from a clocked flip-flop, then registers, RAM of growing sizes and a counter.",
    why: "Adds time: circuits that remember their previous state.",
    localLessons: [], officialFor: "clocked (sequential) circuits, which the local engine does not simulate" },
  { number: 4, title: "Machine language",
    builds: "Small programs written directly in the computer's own instruction language.",
    why: "You see what the hardware you are about to build must be able to do.",
    localLessons: [], officialFor: "the assembler language, CPU emulator and screen/keyboard I/O" },
  { number: 5, title: "Computer architecture",
    builds: "The CPU and memory joined into a complete computer that runs those programs.",
    why: "The hardware half of the journey ends with a working machine.",
    localLessons: [], officialFor: "the CPU, memory map and full-computer tests" },
  { number: 6, title: "Assembler",
    builds: "A program that translates symbolic assembly into the binary the computer loads.",
    why: "The first layer of software that makes the machine practical.",
    localLessons: [], officialFor: "the assembler project and its comparison files" },
  { number: 7, title: "Virtual machine: stack arithmetic",
    builds: "A translator from stack-machine commands (push, pop, add…) to assembly.",
    why: "A simple intermediate language separates compilers from the hardware.",
    localLessons: [], officialFor: "the VM translator and VM emulator" },
  { number: 8, title: "Virtual machine: program control",
    builds: "Branching, functions, calls and returns added to the translator.",
    why: "Real programs need loops and subroutines.",
    localLessons: [], officialFor: "the VM translator's control-flow and function stages" },
  { number: 9, title: "High-level language",
    builds: "Programs in a small object-based language that compiles to the virtual machine.",
    why: "You write software the way users of your computer will.",
    localLessons: [], officialFor: "the high-level language, its compiler and runtime" },
  { number: 10, title: "Compiler: syntax analysis",
    builds: "A tokenizer and parser that turn source code into a structured representation.",
    why: "Understanding program structure is the first half of compiling.",
    localLessons: [], officialFor: "the syntax analyzer and its reference outputs" },
  { number: 11, title: "Compiler: code generation",
    builds: "The second half of the compiler, producing virtual-machine code.",
    why: "Completes the path from high-level source to running machine code.",
    localLessons: [], officialFor: "code generation and testing compiled programs" },
  { number: 12, title: "Operating system",
    builds: "A small library OS: memory management, maths, strings, screen, keyboard and output.",
    why: "The last layer: everything above the hardware is now yours.",
    localLessons: [], officialFor: "the OS library and its test programs" },
];

/** The roadmap project a local lesson belongs to. */
export function projectOf(lessonId: string): RoadmapProject | undefined {
  return ROADMAP.find(project => project.localLessons.includes(lessonId));
}
