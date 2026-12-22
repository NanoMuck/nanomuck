# Beginner NAND learning engine

Original NanoMuck software and scaffolds, not the official Nand2Tetris course
or its reference solutions. Course resources: https://www.nand2tetris.org/ and
https://nand2tetris.github.io/web-ide/. Website materials have separate terms:
https://www.nand2tetris.org/license. Do not copy course lessons, tests or solutions
into the Apache-2.0 tree without checking each asset's license.

## UI contract (Codex-owned core, Claude-owned UI)

`app/src/learning/nandCore.ts` exports:

- `Bit = 0 | 1`, `Pins = Record<string, Bit>`, `ChipLibrary = Record<string, string>`.
- `parseChip(source)` → `{ name, inputs: string[], outputs: string[], parts }`.
- `evaluateChip(source, inputs: Pins, library?: ChipLibrary)` →
  `{ chip, outputs: Pins, signals: Pins, trace: GateTrace[] }`.
- `GateTrace = { id: string, chip: "Nand", inputs: Pins, outputs: Pins,
  connections: Record<string, string> }`.
  IDs are hierarchical instance paths; trace reflects the learner's actual circuit.
  Connections map child pin names to flattened net IDs, including wires crossing
  learner-chip boundaries. This permits real connectivity views instead of mock art.
- `verifyTruthTable(source, spec, library?)` → `{ passed, cases }`, where
  `spec = { inputs: string[], outputs: string[], expected: (inputs: Pins) => Pins }`
  and each case is `{ inputs, expected, actual, passed }`.
- `LearningError` has a readable message (syntax errors include a line number).

`gateLessons.ts` exports `gateLessons: GateLesson[]` and `nandIntroduction`.
Each lesson contains `id`, `title`, `goal`, `concept`, `starter`, `inputs`,
`outputs`, `hints: string[]`, `prerequisites: string[]`, `expected(inputs)`.
IDs are `not`, `and`, `or`, `xor`, `mux`, `half-adder`; chip names are
`Not`, `And`, `Or`, `Xor`, `Mux`, `HalfAdder` (parse source for library keys).
The intro is a working primitive demonstration; exercise starters have empty
PARTS sections, never hidden complete solutions.

Syntax: `CHIP Name { IN a, b; OUT out; PARTS: Nand(a=a, b=b, out=out); }`.
Only scalar combinational circuits: named scalar pins and nets, constants
`true` and `false`, primitive `Nand`, and chips supplied explicitly in the library.
All declared child pins must be connected exactly once. Forward references to
nets work. Undriven nets, multiple drivers, cycles, unknown chips/pins and missing
inputs fail with actionable errors. No host-code execution, downloads or WSL.
Limits bound source size, parts, hierarchy and total primitive evaluations.

## Honest coverage

This starter engine does **not** implement buses, clocked storage, official .tst
commands, CPU/VM/Jack tools, timing simulation, synthesis or fabrication.
Truth-table passing demonstrates behavior for these small exercises only.
Projects beyond these labs must use the official tools until an explicit adapter
and compatibility suite are implemented. The full course roadmap is navigation,
not a claim that all twelve projects run in this local engine.

Progress must be based on real checks, and become stale when source or a dependency
changes. Imported completion flags are not proof: recheck them. Drafts and progress
should be exportable and recoverable; local storage can fail or be cleared. Do not
hide these failures or silently overwrite a learner's work on navigation.
