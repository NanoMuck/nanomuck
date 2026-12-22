# NAND-to-computer course: engine and content architecture

Authoritative design for the in-IDE course engines. It follows the delivery plan in
[NAND_COURSE_IMPLEMENTATION.md](NAND_COURSE_IMPLEMENTATION.md) and the redistribution decision in
[NAND_REDISTRIBUTION_AUDIT.md](NAND_REDISTRIBUTION_AUDIT.md): everything here is original code
and text. Chip names, pin names, the 16-bit instruction encoding, the VM command set and the Jack
grammar are *interface specifications* shared with the public Hack platform so a learner can move
between NanoMuck and the official tools; every description, test, hint and starter is ours.

Language of the code: TypeScript (strict, no dependencies, no `eval` / `new Function`: the Tauri
CSP is `script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:`). Learner-written tools for
the software projects (6, 7, 8, 10, 11) are **JavaScript functions run in a sandboxed Web Worker**
(section 7): no daemon, no WSL, no Python needed, hard-killed on timeout, the same on every OS.
(The first design ran learner Python through the daemon in WSL; a review found that executes a
learner's draft, including an imported one, with access to the owner's Windows files through
`/mnt/c`, and ties the course to WSL path and encoding quirks. A Worker has neither problem.)
Python stays where it already works: the EDA daemon and trusted project scripts (milestone 3).

## 1. Module map (`app/src/learning/`)

| Path | Responsibility |
| --- | --- |
| `hdl/` | Chip description language: lexer, parser, elaboration, simulation (combinational + clocked), built-in chip registry, test vectors with diagnostics, traces, VCD, SystemVerilog export |
| `machine/` | 16-bit Hack-compatible machine: ALU, instruction codec, CPU emulator with trace, memory map, reference assembler, disassembler, program test runner, HDL system chips (CPU, Memory, Computer, ROM32K, Screen, Keyboard) |
| `vm/` | Stack VM: parser, interpreter with frames, reference translator (VM to Hack assembly), native OS built-ins |
| `jack/` | Jack language: tokenizer, parser (tree + XML), reference compiler (to VM) |
| `run/` | Learner-code runners: contract, daemon runner (Python), fixture runner (tests) |
| `course/` | The 12 projects as data, evidence/progress v2, capstone pipeline, SV bridge |
| `fixtures/` | Maintainer solutions used only by tests (never imported by the app; not part of the public source; checked by app/src/learning/solutions.test.ts) |

UI lives in `app/src/components/learning/`; the existing `LearningWorkbench.tsx` becomes the shell.
The existing scalar engine (`nandCore.ts`) and its tests stay untouched until the new engine fully
covers them.

## 2. Chip description language (`hdl/`)

```
CHIP Name {
    IN a, b[16], sel;          // widths in [n], 1..32
    OUT out[16];               // OUT may be empty
    PARTS:
    Not16(in=b, out=nb);
    Mux16(a=b, b=nb, sel=sel, out=out);
}
```

* Comments `//` and `/* */`. Identifiers `[A-Za-z_][A-Za-z0-9_]*`. Keywords `CHIP IN OUT PARTS`.
* A part is `Chip(pin=net, pin[i]=net, pin[a..b]=net[c..d], ...);`. Bit ranges are inclusive, bit 0 is
  the least significant. A pin or net may be sliced on either side of `=`; widths must match.
* `true` / `false` are constant nets (all ones / all zeros) of the width the pin needs.
* Every **input** pin of a part must be connected, every bit exactly once. Output pins may be left
  unconnected. A part pin connected twice, an unknown pin, an unknown chip, a width mismatch, a net
  read but never driven, a net driven twice, a bit of a chip's own `OUT` that nothing drives, and
  recursion are errors with `line:column` and a plain-English hint.
* Internal nets are created by being the destination of an output pin: `out=name` or
  `out[0..7]=name` (width taken from the driver). Order of parts does not matter.
* **Combinational loops** are rejected with the cycle spelled out (`a -> b -> c -> a`). Detection is
  **per pin pair**, not per chip: each chip (built-in or the learner's) has a combinational dependency
  map "output pin -> input pins it reads without waiting for a clock edge". `DFF.out` depends on
  nothing; `Bit/Register.out` on nothing; `RAM*.out` on `address` only (the read is combinational, the
  write is clocked); `PC.out` on nothing; `CPU.outM/writeM` on `instruction` and `inM`, `CPU.addressM`
  and `CPU.pc` on nothing; `Memory.out` on `address`. A learner chip derives its map from its parts.
  A loop is only an error when a path of combinational dependencies closes on itself. Chip-level
  detection would wrongly reject the Computer (CPU `outM` -> Memory `in` -> ... -> CPU `inM`).
* Primitives written natively: `Nand` (a, b -> out) and `DFF` (in -> out, one bit). Everything else
  is either the learner's own chip (library entry) or a **reference built-in** (section 3).
* Caps (configurable): 64 KiB source, 512 parts per chip, hierarchy depth 32, wall-clock budget per
  run call (default 250 ms for interactive evaluation; larger for batch runs).

### Simulation semantics (authoritative)

Two-phase clock. `eval()` settles all combinational logic from the current inputs and the current
sequential state (no state change). `tick()` is the rising edge: every clocked primitive samples
its *current* inputs (computed by an `eval`) into a pending slot. `tock()` is the falling edge:
every clocked primitive's output becomes its sampled value, then logic re-settles. Between `tick`
and `tock` outputs of clocked primitives show the old value. `step()` = `tick(); tock()`.
`DFF`: out(t+1) = in(t). Reference sequential built-ins (`Bit`, `Register`, `RAM*`, `PC`, `Screen`)
follow the same rule: for `Bit`, out becomes `load ? in : out` after the tock. Reading an input
changed after `tick` is a learner-visible event, not an error.

Bus values are non-negative integers `0..2^w-1`; helpers convert to/from signed two's complement
and format as binary/hex/decimal. Evaluation is deterministic.

### Public API (`hdl/index.ts`)

```ts
export interface Diagnostic { severity: "error" | "warning"; message: string; line: number; column: number; hint?: string }
export interface PinSpec { name: string; width: number }
export interface ChipDef { name: string; inputs: PinSpec[]; outputs: PinSpec[]; parts: PartDef[] }
export function parseChip(source: string): { chip?: ChipDef; diagnostics: Diagnostic[] };

export interface ChipLibrary { resolve(name: string): ChipDef | BuiltinChip | undefined }
export function makeLibrary(options: { learner?: Record<string, string>; prefer?: "learner" | "builtin" }): ChipLibrary;

export class Machine {                      // an elaborated, runnable chip
  static build(source: string | ChipDef, library: ChipLibrary, limits?: Limits): { machine?: Machine; diagnostics: Diagnostic[] };
  readonly inputs: PinSpec[]; readonly outputs: PinSpec[]; readonly clocked: boolean;
  set(pin: string, value: number): void;   // bus value, validated against the width
  get(pin: string): number;                // output or internal-visible pin
  eval(): void; tick(): void; tock(): void; step(): void; reset(): void;
  readonly cycle: number;                  // completed tock count
  trace(): TraceNode;                      // hierarchy with pin values after the last eval (for panels)
  record(pins: string[]): Recorder;        // sample pins each eval/tick/tock; to VCD / table
  builtin(path: string): BuiltinInstance | undefined; // e.g. "cpu/rom" to load a program
}
export function runVectors(machine: Machine, table: VectorTable): VectorResult; // per-row result with diagnostics
export function exportSystemVerilog(top: string, library: ChipLibrary): { files: { path: string; text: string }[] };
```

Vector tables (`hdl/vectors.ts`): `{ inputs: PinSpec[], outputs: PinSpec[], clocked: boolean, rows: { set: Record<string,number>, step?: "eval"|"tick"|"tock"|"step", expect: Record<string,number>, note?: string }[], coverage: "exhaustive"|"directed"|"seeded-random" }`.
A failing row reports expected vs actual per output pin as binary and decimal, the **bit positions
that differ**, the row's inputs, and one or two *likely causes* derived from the pattern (output
constant zero or all ones, only one lane wrong, a lane shifted, equal to an input, stuck while
clocked, one cycle late). Coverage is always stated; "exhaustive" is only claimed when it is.

## 3. Reference built-ins and the registry

Reference chips are behavioural TypeScript, shipped as references (like the official suite ships
built-ins): they let a project be tested before earlier projects are finished and let the capstone swap
parts. They are labelled **reference** everywhere in the UI and never offered as the answer to the
project that builds them.

```ts
export interface BuiltinChip { name: string; inputs: PinSpec[]; outputs: PinSpec[]; clocked: boolean;
  /** output pin -> input pins read combinationally; omitted for a purely combinational chip (all depend on all) */
  comb?: Record<string, string[]>;
  doc: { summary: string; pins: Record<string, string> }; create(): BuiltinInstance }
export interface BuiltinInstance { eval(inputs: Record<string, number>): Record<string, number>;
  tick?(inputs: Record<string, number>): void; tock?(): void; reset?(): void }
export function registerBuiltin(chip: BuiltinChip): void;
```

`hdl/` registers: `Nand`, `DFF` (primitives); gates `Not And Or Xor Mux DMux`; 16-bit and multi-way
`Not16 And16 Or16 Mux16 Or8Way Mux4Way16 Mux8Way16 DMux4Way DMux8Way`; arithmetic `HalfAdder FullAdder
Add16 Inc16 ALU`; memory `Bit Register RAM8 RAM64 RAM512 RAM4K RAM16K PC`. `machine/hdlChips.ts`
registers `ROM32K` (instance method `load(words)`), `Screen` (RAM 8K, `pixels()`), `Keyboard`
(`press(code)`), `Memory`, `CPU`, `Computer`, all with the Hack semantics of section 4, reusing
`machine/alu.ts` and `machine/isa.ts`. Out-of-range RAM addresses raise a diagnostic, not a crash.

## 4. Machine (`machine/`)

* 16-bit words, A register, D register, program counter `pc` (15 bits), ROM 32K words, RAM 16K words
  at 0..16383, screen RAM 8K words at 16384..24575 (512x256 monochrome, 32 words per row, bit 0 =
  leftmost pixel of the word), keyboard word at 24576 (0 when no key).
* **A-instruction** `0vvvvvvvvvvvvvvv` (value 0..32767). **C-instruction** `111accccccdddjjj`: `a` selects
  `A` (0) or `M = RAM[A]` (1); `cccccc` = ALU control `zx nx zy ny f no`; `ddd` = destination bits
  `A D M` (d1 = A, d2 = D, d3 = M); `jjj` = jump on the ALU output (`out<0`, `out=0`, `out>0` for j1 j2 j3).
  `alu.ts`: `alu(x, y, zx, nx, zy, ny, f, no) -> { out, zr, ng }` (zx: x=0; nx: x=~x; zy; ny; f: out = f ? x+y : x&y; no: out=~out; 16-bit wrap).
* CPU step: fetch `ROM[pc]`; A-instr loads A and `pc++`; C-instr computes the ALU from D and (A or M), writes
  the destinations (M writes RAM[A] using the *old* A), then `pc = jump ? A_old : pc+1` where the jump
  target is the value of A before the instruction. `reset` zeroes pc.
* Emulator (`cpu.ts`): `HackComputer { rom, ram, a, d, pc, cycle; step(): TraceEntry; run(max, until?); reset(); pressKey(code); screenPixels() }`.
  `TraceEntry = { cycle, pc, word, text, aBefore, aAfter, dBefore, dAfter, write?: {address, before, after}, jumped }`. A ring buffer keeps the last 4096.
* Assembler (`assembler.ts`): two passes; `(LABEL)`, `@symbol`, predefined `R0..R15 SP LCL ARG THIS THAT SCREEN KBD`, variables allocated from 16 in order of first use, comments `//`, whitespace, numbers 0..32767. Output `string[]` of 16-char binary lines. Errors carry the source line and a hint. `disassemble(word)` for the trace.
* Program tests (`programs.ts`): `{ setup: { ram?: Record<number, number>, keyboard?: number }, run: { maxCycles: number, stopAtPc?: number }, expect: { ram?: Record<number, number>, screenNonZero?: boolean } }` -> result with the first mismatch, cycle count and a summary of the last 32 trace entries.

## 5. VM and software stack (`vm/`, `jack/`)

* **VM language** (stack machine): `push|pop <segment> <i>` with segments `constant argument local static this that pointer temp`; arithmetic/logic `add sub neg eq gt lt and or not`; control `label L`, `goto L`, `if-goto L`; functions `function f n`, `call f m`, `return`. Comments `//`. Files are named; `static i` of file `F` is the symbol `F.i`.
* **Memory model**: `SP=RAM[0] LCL=RAM[1] ARG=RAM[2] THIS=RAM[3] THAT=RAM[4]`, `temp = RAM[5..12]`, `R13..R15` scratch, statics from 16 (up to 255), stack from 256, heap from 2048.
* **Calling convention**: `call f m` pushes a return address and `LCL ARG THIS THAT`, sets `ARG = SP - m - 5`, `LCL = SP`, jumps; `function f n` pushes `n` zeros; `return` restores the caller frame and leaves the value at the caller's `ARG[0]`. Bootstrap: `SP = 256; call Sys.init 0`.
* `vm/vm.ts`: `VmMachine` interprets VM programs directly on a RAM model identical to the Hack RAM, step-able, with a frame view (`frames(): { function, argument, local, returnTo }[]`), `stack(): number[]`, native OS built-ins (`vm/os.ts`: `Math.* Memory.* Array.* String.* Output.* Screen.* Keyboard.* Sys.*`, console output buffer, screen writes into RAM). A program that does not define an OS function falls back to the native one; a learner-supplied definition takes precedence.
* `vm/translator.ts`: reference translator VM text to Hack assembly (with optional bootstrap), the behavioural oracle for projects 7 and 8 and the capstone.
* **Jack** (`jack/`): classes with `static`/`field` variables, `constructor`/`function`/`method` subroutines, types `int char boolean` and class names, statements `let do if else while return`, expressions with the 9 binary operators (left to right, no precedence) `+ - * / & | < > =` and unary `- ~`, array indexing, string constants, `true false null this`. Tokenizer emits `{type, text, line}`; parser emits a tree and the standard XML-style rendering (`jack/xml.ts`); compiler emits VM code (`jack/compiler.ts`). Behavioural oracle: run on `VmMachine`.

## 6. Course content (`course/`)

```ts
export interface CourseProject { id: string; number: number; title: string; track: "hardware" | "software";
  outcomes: string[]; prerequisites: number[]; instructions: string /* Markdown, ours */; tasks: CourseTask[] }
export interface CourseTask { id: string; title: string; kind: TaskKind; starter: string; spec: string;
  hints: [string, string, string]; judge: Judge; trace?: TraceKind[]; references?: string[] }
type TaskKind = "hdl-comb" | "hdl-seq" | "asm-program" | "hdl-computer" | "py-function" | "jack-program" | "jack-class";
```
Starters are blank (an empty implementation skeleton). Hints reveal reasoning, never a finished circuit
or routine. Judges are TypeScript functions of the learner artifact returning `{ passed, results[], feedback[] }`
using the **oracles** (behavioural models and reference tools), never stored solutions.
Evidence/progress v2: `{ taskId, artifactHash, checker: { id, version }, result, ranAt, selfReported?, explanation? }`;
edits invalidate matching evidence; imports never certify; predictions and explanations are stored
as written. Persistence: localStorage `nanomuck.learning.v2` with migration from v1, export/import.

## 7. Bounded runner for learner JavaScript (`run/`)

```ts
export interface RunCase { id: string; args: unknown[] }                 // JSON-serialisable
export interface RunRequest { source: string; entries: string[]; cases: { entry: string; case: RunCase }[];
  limits?: { totalMs?: number; caseMs?: number; outputBytes?: number } }
export type CaseStatus = "ok" | "exception" | "timeout" | "bad_return" | "output_limit" | "skipped";
export interface CaseResult { id: string; status: CaseStatus; value?: unknown; error?: string; stack?: string; ms: number; logs: string[] }
export interface RunResult { status: "ok" | "syntax_error" | "missing_entry" | "timeout" | "crashed" | "unavailable";
  error?: string; line?: number; column?: number; results: CaseResult[]; totalMs: number }
export interface LearnerRunner { run(request: RunRequest): Promise<RunResult> }
```

`WorkerRunner` (browser): builds a `blob:` Worker whose script is a one-line hardening prelude
(removes `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `importScripts`, `Worker`, `indexedDB`,
`caches`, `BroadcastChannel` and `navigator.sendBeacon` from the global scope and its prototype chain,
keeps a private `postMessage`) followed by the learner's source (no `eval`: the source is the script;
line numbers are corrected for the prelude). The harness posts `start` and `done` messages per case;
the main thread runs a watchdog and `terminate()`s the worker on a case or total timeout, marking
the remaining cases `skipped`. `console.log` is captured (capped). Return values must survive
`structuredClone` and JSON. A fresh worker per run. **Not a security boundary against a malicious
draft** (it removes the easy network and storage paths; the daemon is reachable by `connect-src`
otherwise), so imported drafts are never auto-run: the learner presses Run and a one-line notice says
the code runs in a sandboxed Worker. `NodeVmRunner` (tests, fixtures): the same contract on `node:vm`
with a timeout. Judging happens in TypeScript against the reference tools; the runner only calls
the learner's function and returns data. Results are **self-attested by the browser**: evidence says so.

Browser tests of this runner must run under the production CSP (Playwright adds the Tauri policy
header with the e2e port) and show that a blob Worker starts, a learner function runs, an infinite
loop is killed, and `eval` fails.

## 8. Capstone (`course/capstone.ts`)

Pipeline: Jack source -> **compile** (mine | reference) -> VM -> **translate** (mine | reference) -> asm ->
**assemble** (mine | reference) -> ROM -> **run** on (my gate-level Computer | reference CPU). Each stage
records input and output SHA-256 and the stage's tool identity (`mine` = the learner's JavaScript,
`reference`, or `fixture`) in a manifest; the package (sources, VM, asm, hack, manifest JSON) is
reproducible byte for byte. Mixed mode is allowed and labelled. **A pass with any `reference` stage
is reported as exactly that** ("compiled by the reference compiler; assembled by yours; ...") and
is never reported as "you built the computer"; only an all-`mine` run on the learner's own Computer
earns that sentence in the evidence record.
The gate-level run **flattens the learner's chips to a levelised NAND/DFF netlist in typed arrays**
and runs outside React render (a Worker for long runs). The memory system of the capstone computer
uses the reference `RAM16K`, `Screen`, `Keyboard` and `ROM32K` built-ins (a RAM16K of flip-flops is
not simulable in a browser); the learner's CPU, ALU, registers and PC are their own gates unless a
chip is swapped to its reference. Targets, to be measured before the capstone is designed around
them: at least 20,000 cycles per second for a CPU built from the learner's gates, and a startup
sequence plus the capstone program within 5 seconds.

## 9. SystemVerilog bridge

`exportSystemVerilog` turns a learner chip (and the learner chips it uses) into structural SystemVerilog
(`Nand` and `DFF` modules plus one module per chip; slices become concatenations); `generateTestbench`
turns the visible vector table into a self-checking bench ending in `PASS:` or `$fatal`. The IDE creates a
NanoMuck digital project from the files and runs the existing Verilator simulation and Yosys
synthesis through the daemon. This is a learning bridge; the exported design is not a tapeout-ready
chip.

## 10. Testing strategy

Per engine: unit tests, deterministic seeds, property/differential tests (translator output on
the emulator vs the VM interpreter; compiler output vs expected behaviour). Per project: the
visible tests pass for the maintainer fixture, fail for the blank starter and for seeded faults
(mutation checks). Daemon runner: native tests against the real runtime (infinite loop, memory,
output flood). Browser: edit -> run -> failure feedback -> fix -> pass -> reload journeys. Where the
window was built in the same copy, `app/src/learning/solutions.test.ts` checks that `app/dist` has neither the mark nor the text of a solution. Performance budgets are asserted with generous margins.
