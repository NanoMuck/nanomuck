# NAND-to-computer: reviewed delivery plan

13 October 2026. Codex integration of Claude's course audit and independently
checked upstream references. This is a companion curriculum, not the official
Nand2Tetris course or an already completed simulator suite.

This document governs implementation. An earlier draft asked for a blanket ban on all
working chip implementations and test fixtures. That is not an adopted technical or
legal requirement.

## Current state

15 October 2026 source milestone: first-time learners now open a digital-design
orientation instead of immediately landing in the editor. It explains bits/pins,
the predict/build/check/explain loop, local storage/export, and runtime scope.
An ungraded NAND prediction gives corrective feedback before the explorer.
Existing selected labs and drafts resume unchanged; damaged-data protection stays
in place. Orientation practice answers are not persisted or graded as course
completion. Per-lesson saved predictions/explanations remain future work.
This milestone is source-only, not included in the previous alpha.5 installer.

- Implemented: scalar combinational learner HDL engine; NAND explorer and six
  graded local labs; truth tables, signal traces, progressive hints, saved drafts
  and import/export. Passing a lab is not passing the entire official project.
- Implemented in source this update: readable learning entry across three themes,
  offline entry test, and twelve original module briefs with prerequisites,
  deliverables, three checkpoints, reflection and honest support descriptions.
- Still absent locally: buses, clocked state, official test-script execution,
  CPU/VM emulation, assembler/compiler runners and assessed full-course progression.
- The course map currently links to the official tools for those missing parts.
  Linked or embedded tools have separate storage; there is no claimed file sync.
- These new source changes are not in the previously built alpha.5 installer.

## Course spine

Follow the [official twelve-project order](https://www.nand2tetris.org/course):

| Stage | What the learner builds | Evidence to collect |
|---|---|---|
| Orientation | Bits, pins, a truth table, a first editable circuit and a saved workspace | Predict a row, repair a fault, export and restore work |
| 1–2: logic and arithmetic | Gates, selectors, adders and ALU | Truth-table or vector failures explained and repaired |
| 3–5: state and architecture | Registers, RAM, programs and integrated CPU/computer | Clock traces, subsystem tests and program behavior |
| 6–8: translation | Assembler and VM translation | Reference comparisons and execution-state checks |
| 9–12: software stack | Jack application, compiler and OS library | Language/API tests and a runnable integrated program |

Keep the optional SystemVerilog/synthesis/ASIC extension separate from the Hack
HDL course. A learner-designed computer is not automatically a tapeout-ready chip.

## Fixed lesson pattern

Every lesson uses: **Goal → Concept → Predict → Build → Check → Explain → Next**.

The learner must know what file to edit, what inputs mean, what constitutes a pass,
how to inspect a failure and where work is saved. Hints reveal reasoning in stages,
not a prefilled complete answer. No reward badge substitutes for test evidence.

The course workspace has a module tree on the left, brief/editor tabs in the
center, circuit/state inspector on the right, and test failures/output below.
Course overview is not another large collection of buttons. The IDE tool tour
has its own entry point, linked once from orientation.

## Implementation milestones

1. **Course shell and orientation.** Start first-time users with orientation;
   returning users resume. Add module outcomes, prerequisite guidance, prediction
   and explanation storage. Preserve existing drafts/imports. First-time course
   navigation must be browser-tested without WSL.
2. **Useful local logic track.** Add scalar demultiplexer/full-adder exercises and
   original debugging/parity/majority exercises. Keep learner implementations blank;
   regression fixtures may contain minimal independently authored test circuits.
3. **Multi-bit logic.** Implement and test widths, indexing, slices and mismatch
   diagnostics. Test vectors and seeded random checks must state coverage, never
   claim exhaustive coverage for large input spaces.
4. **Sequential learning.** Deterministic tick/tock state, DFF primitive, state
   traces and storage exercises. Allow state feedback, reject combinational loops.
5. **Real tool/workspace handoff.** Inspect actual upstream tool licenses and
   integration APIs before choosing a managed local adapter or external handoff.
   Preserve learner files and record actual test outputs. Do not synchronize across
   third-party storage or claim official tests ran without observing them.
6. **Software projects and capstone.** Run learners' own translators/compiler in an
   explicitly selected runtime with bounded execution and supplied comparisons.
   End with a reproducible program package, then offer the separate SV/ASIC track.

Each milestone needs reviewed code, unit tests, a beginner browser journey and
packaged-app verification. Do not label the course complete after the shell alone.

## Progress and evidence

- Verified locally: record checker identity, input/source hash and actual result.
- Official-tool results: verified only if an adapter observes a completed test;
  otherwise label the learner's entry **self-reported**.
- Explanations: record as written, not automatically correct.
- Edits invalidate matching prior evidence; imports cannot silently certify work.
- Export/import must retain drafts and evidence provenance. Never delete a user's
  work to reset a lesson without confirmation and an export option.

## Reference and redistribution boundary

Codex checked the [course](https://www.nand2tetris.org/course), all project01 through
project12 URLs, [software](https://www.nand2tetris.org/software), official Web IDE
URL and [license page](https://www.nand2tetris.org/license) on 13 October 2026.
The website states CC BY-NC-SA 3.0 for its materials/tools and the authors request
that completed course solutions not be publicly posted. That request and our
learner-facing no-answer policy are distinct from a blanket ban on implementing
logic or maintaining necessary engine tests.

Use original companion explanations and links. Do not assume Apache-2.0 on this
repository relicenses upstream course materials. Check each upstream artifact's
actual license and terms before redistribution or deeper embedding. This check
does not certify permissions for every possible future integration.
