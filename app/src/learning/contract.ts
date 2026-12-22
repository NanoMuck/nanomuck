// The learning engine's contract as documented in docs/NAND_LEARNING_ENGINE.md (Codex owns the
// engine in nandCore.ts and the exercises in gateLessons.ts). The workbench is written against
// these types and receives the engine as a prop, so TypeScript checks the real engine against
// them where App.tsx passes it in.

export type Bit = 0 | 1;
export type Pins = Record<string, Bit>;
/** Chip name -> HDL source of a chip the circuit may use besides the primitive Nand. */
export type ChipLibrary = Record<string, string>;

export interface ParsedChip { name: string; inputs: string[]; outputs: string[]; parts: unknown }
export interface GateTrace {
  id: string; chip: "Nand"; inputs: Pins; outputs: Pins;
  /** Pin -> flattened net id, including nets that cross the learner's chip boundaries. */
  connections?: Record<string, string>;
}
export interface Evaluation { chip: string; outputs: Pins; signals: Pins; trace: GateTrace[] }
export interface TruthTableSpec { inputs: string[]; outputs: string[]; expected: (inputs: Pins) => Pins }
export interface TruthTableCase { inputs: Pins; expected: Pins; actual: Pins; passed: boolean }
export interface Verification { passed: boolean; cases: TruthTableCase[] }

export interface LearningEngine {
  parseChip: (source: string) => ParsedChip;
  evaluateChip: (source: string, inputs: Pins, library?: ChipLibrary) => Evaluation;
  verifyTruthTable: (source: string, spec: TruthTableSpec, library?: ChipLibrary) => Verification;
}

export interface GateLesson {
  id: string; title: string; goal: string; concept: string; starter: string;
  inputs: string[]; outputs: string[]; hints: string[]; prerequisites: string[];
  expected: (inputs: Pins) => Pins;
}

/** The engine's errors carry a readable message (with a line number for syntax errors). */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
