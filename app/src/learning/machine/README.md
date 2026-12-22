# machine/ : the Hack-compatible 16-bit machine, assembler and program-test harness

Maintainer documentation. Everything here is original code and text; chip names, pin names, the
16-bit encoding and the memory map are interface specifications shared with the public Hack platform
(see `docs/NAND_COURSE_ARCHITECTURE.md` sections 3 and 4 and `docs/NAND_REDISTRIBUTION_AUDIT.md`).

## STATUS (update this block first when you stop)

Deliverables of the brief:

| # | Deliverable | State |
| --- | --- | --- |
| 1 | `alu.ts` / `isa.ts` tests with independent oracles | done (`alu.test.ts`, `isa.test.ts`, oracles in `testSupport.ts`) |
| 2 | `memory.ts` | done (`memory.test.ts`) |
| 3 | `cpu.ts`: `cpuStep`, `HackComputer`, trace ring, snapshot, halted | done (`cpuStep.test.ts`, `cpu.test.ts`) |
| 4 | `assembler.ts` | done (`assembler.test.ts`) |
| 5 | `loader.ts` | done (`loader.test.ts`) |
| 6 | `programs.ts` | done (`programs.test.ts`) |
| 7 | `hdlChips.ts` | done (`hdlChips.test.ts` drives the chips by hand; `hdlChips.engine.test.ts` runs them inside the HDL engine) |
| 8 | `programFamilies.ts` (seeded oracles for 14 programs) | done (`fixtures.test.ts`, including mutation testing) |
| 9 | at least 30 hand-derived golden words | done (`golden.test.ts`: 71 single-instruction words and 4 golden programs) |
| 10 | this README | done |

Last full run: `cd app && npx vitest run src/learning/machine` = 12 files, 689 tests, all passing. Where the
course solutions are not there, 76 of them are skipped.
`cd app && npx tsc -b --pretty false` = no error. A faster check of just this module:
`npx tsc -p src/learning/machine/tsconfig.check.json`.

Not done here: nobody calls `registerMachineChips()` yet (`hdl/` and `machine/` were built in parallel with
disjoint files, and `hdl/` must not import `machine/`). The integrator must call it once at start-up (after
importing `hdl/`), otherwise a learner chip that uses `CPU`, `Memory`, `ROM32K`, `Screen`, `Keyboard` or
`Computer` gets "unknown chip".

## Files

| File | What it is |
| --- | --- |
| `alu.ts` | `alu()`, `controlBits()`, `toSigned()`: the single ALU used by the emulator, the CPU chip and the HDL reference ALU |
| `isa.ts` | instruction tables `COMP`/`DEST`/`JUMP`, `decode`, `encodeA`, `encodeC`, `disassemble`, reverse lookups, constants |
| `memory.ts` | `HackMemory` (RAM + screen + keyboard in one `Uint16Array`), screen helpers, memory faults |
| `cpu.ts` | `cpuStep` (the one pure instruction step), `HackComputer` (emulator, trace, snapshots, breakpoints) |
| `assembler.ts` | `assemble()` (two passes, diagnostics, listing, symbols) and `disassemble()` |
| `loader.ts` | `parseHack()` / `toHackText()` for the `.hack` text format |
| `programs.ts` | `ProgramTest`, `runAssembly()` and the plain-English result |
| `hdlChips.ts` | reference chips `ROM32K`, `Screen`, `Keyboard`, `Memory`, `CPU`, `Computer` and `registerMachineChips()` |
| `prng.ts` | seeded mulberry32 generator for tests and fixtures (no `Math.random` anywhere) |
| `testSupport.ts` | independent specification tables and a reference interpreter, for tests only |
| `programFamilies.ts` | what 14 small programs must do, as test families (tests only); the programs are not part of the public source |
| `testPrograms.ts` | four made-up programs with their test families (tests only) |

## Instruction set

16-bit words. A-instruction `0vvvvvvvvvvvvvvv` loads a 15-bit value (0..32767) into A. C-instruction
`111accccccdddjjj`: `a` picks the second ALU operand (0: A, 1: M = RAM[A]); `cccccc` are the ALU control bits
`zx nx zy ny f no`; `ddd` are the destination bits A, D, M (`d1 d2 d3`); `jjj` jump on the ALU output when it is
negative, zero or positive (`j1 j2 j3`). The ALU computes on x = D and y = A or M: `zx` zeroes x, `nx` complements
x, `zy`/`ny` the same for y, `f` chooses `x + y` (1) or `x & y` (0), `no` complements the output; 16-bit wrap.
`isa.ts` holds the 28 computations (18 with A, 10 with M), the 8 destinations and the 8 jumps. Words with bit 15
set that are not one of those 28 x 8 x 8 instructions are not valid Hack code: the emulator still executes them
(the hardware decodes only bit 15) and reports an `invalid-instruction` fault; `disassemble` prints them as
`invalid <16 binary digits>`, deliberately not assembly.

## Memory map (`memory.ts`)

`0..16383` RAM, `16384..24575` screen (8192 words = 512 x 256 pixels, 32 words per row, bit 0 of a word is the
LEFTMOST of its 16 pixels, 1 = black), `24576` keyboard (0 when no key; read-only for programs). Addresses
`24577..32767` exist on the 15-bit bus but hold nothing. `HackMemory` is one `Uint16Array(24577)`; the screen is a
live window onto it. Every accessor range-checks: an unmapped read returns 0, an unmapped or keyboard write is
ignored, a value that is not a 16-bit integer is rejected, and each of those records a `MemoryFault` with a plain
message and a hint (the first 32 are kept, all are counted). Nothing is ever `undefined` or an exception.

## cpuStep: the single definition of an instruction

`cpuStep(state, instruction, inM, reset)` is pure and returns the next `a`, `d`, `pc` together with the CPU pins
`outM`, `writeM`, `addressM`, `jumped`, `zr`, `ng`. Semantics (exactly as in the architecture document):

* A-instruction: `A = value`, `pc = pc + 1`, nothing is written; `outM` is 0 (the specification leaves it open).
* C-instruction: the ALU sees the registers as they were BEFORE the instruction. Then, together: M destination
  writes `RAM[A_old]`; A and D destinations take the ALU output; `pc = jump taken ? A_old : pc + 1`.
  So `AM=M-1` stores at the old A and then moves A, and `A=A+1;JMP` jumps to the old A.
* `reset = 1` forces `pc = 0` and nothing else: the instruction's other effects still happen.
* `pc` is 15 bits and wraps from 32767 to 0; a jump uses the low 15 bits of A; `addressM` is the low 15 bits of
  the old A.

`HackComputer.step()/run()` and the CPU chip in `hdlChips.ts` both call this one function (the chip calls it
from `eval` to read `outM`/`writeM` and from `tick` to compute the next registers), so they cannot drift. This is
verified two ways: `cpuStep.test.ts` compares it with the independent interpreter in `testSupport.ts` and with
nine deliberately wrong variants, and `hdlChips.test.ts` runs the Computer chip, `HackComputer` and that
interpreter side by side on 120 random programs.

## HackComputer (`cpu.ts`)

`rom` (32768 words; an empty word is 0 and executes as `@0`), `memory`/`ram` (24577 words), `a`, `d`, `pc`,
`cycle`. `loadProgram(words)` (RangeError for more than 32768 words or a non-word), `step(): TraceEntry`,
`run(maxCycles, until?, options)` returning `{ cycles, reason }`, `reset()` (only the pc: the hardware reset
line), `restart()` (power-on: registers, cycle count, RAM, screen, keyboard, faults and trace; ROM and
breakpoints stay), `pressKey(code)`, `release()`, `ramWord`, `screenWords`, `screenPixels`, `pixel`,
`screenNonZero`, `addBreakpoint`/`removeBreakpoint`/`clearBreakpoints`, `snapshot()`/`restore()`.

* **Trace**: a ring buffer of the last 4096 steps in parallel typed arrays (recording allocates nothing).
  `TraceEntry` is the document's `{ cycle, pc, word, text, aBefore, aAfter, dBefore, dAfter, write?, jumped }`
  plus `pcAfter`, `inM?` (RAM[A] when the instruction reads M) and `out?` (the ALU output of a C-instruction, which
  is what a jump tests even when nothing is stored). `write` is present when the instruction stored a word (the
  new value may equal the old one) and absent when nothing was stored or the write was ignored.
* **Halted**: `halted` is true in the standard end loop `(END) @END 0;JMP` (at the `@END` or at the jump) and for an
  unconditional jump to itself. The loop must store nothing: `D=0;JMP` is not a halt. `run()` stops there by default.
* **run() stop reasons**, checked after every instruction in this order: `fault`, `until`, `breakpoint`,
  `stopAtPc`, `endOfProgram`, `halted`; otherwise `maxCycles`. Before the first instruction only `halted` and
  `endOfProgram` are checked, so a run that starts on a breakpoint still executes once.
* **Faults**: reading or writing an unmapped address, writing the keyboard word, executing an invalid word. The
  machine carries on exactly as hardware would (reads give 0, writes are ignored) and records a `MachineFault`;
  `run()` stops at the first one unless `stopOnFault: false`.
* **snapshot/restore** copies registers, cycle count and memory (the ROM only when asked) and clears the trace.

## Assembler (`assembler.ts`)

```
// comment                anything from // to the end of the line; blank lines and any whitespace are free
(LABEL)                   names the address of the NEXT instruction; takes no address of its own
@value | @symbol          A-instruction: 0..32767, or a predefined symbol, label or variable
dest=comp;jump            C-instruction; `dest=` and `;jump` are each optional
```

Symbols use letters, digits and `_ . $ :`, must not start with a digit and are case-sensitive. Predefined:
`R0..R15` = 0..15, `SP LCL ARG THIS THAT` = 0..4, `SCREEN` = 16384, `KBD` = 24576. Any other symbol that is not a
label is a variable, allocated from 16 in order of first use (up to 16383; the next one would land on the
screen and is an error). `assemble(source)` never throws and returns `{ ok, words, binary, symbols, symbolTable,
listing, diagnostics }`; `words`/`binary` stay empty when there is an error, so a broken program cannot be run by
accident. `listing` has one `{ line, address, text, word }` per instruction that assembled. Every diagnostic has a
line, a column and a hint; at most 100 are kept, then a note says more were found.

**Accepted spellings.** The canonical mnemonics are exactly those of `isa.ts`. Two other unambiguous spellings
are ACCEPTED WITH A WARNING, because the course tools take only the canonical form: commutative operand order
(`A+D`, `M+D`, `A&D`, `M&D`, `A|D`, `M|D`, `1+D`, `1+A`, `1+M` read as `D+A`, `D+M`, `D&A`, `D&M`, `D|A`, `D|M`,
`D+1`, `A+1`, `M+1`) and destination letters in another order (`DM` as `MD`, `MA` as `AM`, `DA` as `AD`, `ADM` as
`AMD`). Case is never folded: `d=m` is an error with a hint.

**Errors** (each with a hint): an unexpected character or a single `/`; a label with no name, with spaces, with a
missing `)`, with text after it, starting with a digit, named like a predefined symbol, or defined twice ("already
defined on line N"); `@` with no operand, a negative operand, spaces inside a symbol, a value above 32767, a
symbol starting with a digit; a second `=` or `;`, `=` after `;`, nothing before `=`, nothing to compute, a jump
without a computation or without a jump name; a destination that is not M, D, MD, A, AM, AD or AMD (repeated
letters, lower case, a computation given as destination); a computation the ALU cannot do, with a **did-you-mean**
suggestion and special hints (a jump or destination used as a computation, a number other than 0, 1, -1,
`A+M` which mixes registers, `A+A`, lower case, `0-D` for `-D`); two names with no operator; an unknown jump
(suggestion, lower case, a computation used as a jump); more than 32768 instructions; too many variables; a source
longer than 4,000,000 characters.

**Warnings**: the two accepted spellings above; `@A`, `@D`, `@M` (a variable with that name, not the register);
`@sp` and other lower-case look-alikes of a predefined symbol; and an **undefined label**: Hack has no undefined
symbol (an unknown name silently becomes a variable), so a variable that is the target of the very next jump gets
a warning that the label is probably misspelt, with a did-you-mean among the real labels.

`disassemble(word)` gives canonical text. For every valid word `assemble(disassemble(word)) === word` (tested on
all 32768 A words, all 1792 valid C words, random programs).

## `.hack` files (`loader.ts`)

`parseHack(text)` accepts 16-character lines of `0` and `1`, ignores blank lines, trims lines, and reports every
other line with its line and column and a hint (assembly source, comments, decimal or hexadecimal numbers, wrong
length); more than 32768 words is an error. It never throws; `words` is filled only without an error.
`toHackText(words)` writes one binary word and a newline per line.

## Program tests (`programs.ts`)

```ts
ProgramTest = { setup: { ram?, keyboard? }, run: { maxCycles, stopAtPc?, stopWhenHalted? }, expect: { ram?, screenNonZero? } }
runAssembly(source | words, test) -> { passed, cycles, mismatches: [{ address, expected, actual }], timedOut, halted,
                                       summary, lastTrace (32 entries), stopReason, ranOffEnd, faults, diagnostics, screenNonZero }
```

* A malformed test throws `ProgramTestError` (a mistake in the test, not in the program); everything wrong with the
  PROGRAM (assembly errors, unloadable words, time-out, fault, wrong memory) comes back as `passed: false` with a
  summary in plain English, for example `RAM[2] (R2) is 5, but the test expects 7.`
* How a run ends: by default at the end loop (`stopWhenHalted` true); `stopAtPc` stops after the step that lands
  on that address, before that instruction runs; with `stopWhenHalted: false` and no `stopAtPc` the run is a
  FIXED-LENGTH run of exactly `maxCycles` cycles (for a program that polls the keyboard forever) and using them all
  is not a time-out. In every other case using up `maxCycles` is a time-out and a failure.
* A program that runs past its last instruction is stopped there and its memory is compared; `ranOffEnd` says so and
  the summary tells the learner to end with `(END) @END 0;JMP`. That is a note, not a failure (design decision).
* Keys are not scripted: `setup.keyboard` holds one key code for the whole run.

## HDL chips (`hdlChips.ts`)

`registerMachineChips()` registers six reference chips with `registerBuiltin` (safe to call more than once). They
are behavioural, labelled "Reference chip:" in their `doc.summary`, and are never offered as the answer to the
project that builds them.

| Chip | Pins | Clocked | `comb` (output -> inputs it reads without a clock edge) | Instance extras |
| --- | --- | --- | --- | --- |
| `ROM32K` | `address[15]` -> `out[16]` | no | `out: [address]` | `load(words)`, `length`, `words` (no `reset`: a ROM keeps its program) |
| `Screen` | `in[16] load address[13]` -> `out[16]` | yes | `out: [address]` | `pixels()`, `words()` |
| `Keyboard` | -> `out[16]` | no | `out: []` | `press(code)`, `release()` |
| `Memory` | `in[16] load address[15]` -> `out[16]` | yes | `out: [address]` | `pressKey`, `releaseKey`, `peek`, `poke`, `screenPixels`, `diagnostics()`, `clearDiagnostics()`, `report` |
| `CPU` | `inM[16] instruction[16] reset` -> `outM[16] writeM addressM[15] pc[15]` | yes | `outM, writeM: [instruction, inM]`; `addressM, pc: []` | `a`, `d`, `pc` (committed registers) |
| `Computer` | `reset` -> (none) | yes | `{}` | `loadProgram`, `pressKey`, `releaseKey`, `screenPixels`, `ramWord`, `setRamWord`, `registers()`, `cycle`, `diagnostics()`, `report` |

Clocking follows the architecture document: `eval()` computes outputs from the current inputs and the committed
state and never changes state; `tick()` samples the inputs into a pending slot; `tock()` commits it, so between
tick and tock the pins still show the old registers and memory. A `tock` without a `tick` changes nothing. The
per-pin `comb` maps are what lets a learner-wired Computer (CPU `outM` -> Memory `in`, Memory `out` -> CPU `inM`)
pass loop detection; `hdlChips.engine.test.ts` builds exactly that design, and shows that the same wiring with a
CPU that declares no map IS rejected as a combinational loop.

`Computer` is CPU + ROM32K + Memory wired as in the course (ROM addressed by the CPU's `pc`, Memory by
`addressM`, memory word fed back to `inM`). It reads memory only for an instruction that uses M, so a program
that keeps a constant in A never reports an unmapped read by accident. `Memory` holds RAM, screen and keyboard in
a `HackMemory`; an address above 24576 is a diagnostic, never a crash: a read gives 0 (warning), a write is
ignored (error), a write to the keyboard word is ignored (warning). The same text is handed to `report`, which
the HDL machine sets on every built-in instance, so it shows up among the machine's runtime notes (once per
distinct message). Inside a learner-wired Computer the Memory is looked up at `addressM` on every cycle, so a
program that merely holds a value above 24576 in A gets a "harmless if the CPU does not use M" note.

## Programs for the tests

Fourteen programs solve exercises of the course, so they are not part of the public source: `../testSolutions.ts`
looks for them, and a test that needs one is skipped when they are not there. The other tests use the four programs
of `testPrograms.ts`. The fourteen: `add_cells`, `max_of_two` (correct when
the difference overflows), `sum_to_n`, `multiply_by_adding`, `absolute_value`, `sign_of`, `countdown_fill`,
`copy_array` (through pointers), `count_set_bits`, `swap_cells`, `min_of_array`, `fibonacci`, `clear_screen` and
`fill_while_key` (never halts). `programFamilies.ts` gives each a `family(seed, random?)` of `ProgramTest`s: hand-picked
edge cases plus seeded random ones, whose expected RAM is computed by plain JavaScript that shares nothing with
the assembler or emulator (Binet's formula for Fibonacci, `Math.max`, `%`, ...). Hand-derived values are checked
in `fixtures.test.ts` ("the oracles agree with hand-derived values").

Every test starts the output cells (for the programs that have a separate output cell or window) and the scratch
RAM 13..31 (where variables live) at `0xBEEF`, so a program that forgets to initialise a variable or an output
cannot pass because RAM happens to be zero. Nothing is ever expected of the scratch cells, except the two
sentinels `clear_screen` guards around its variable.

**Mutation testing** (`fixtures.test.ts`): every line of every program is edited (deleted, computation moved to
a neighbour in the table, destination or jump swapped, number +-1) and the family must notice. A mutant is
killed when a case fails, or when the way the program ends changes (a halting program no longer reaches its end
loop, the forever program halts or runs off its end). Mutants that no test can tell from the original are
classified by three provable rules (a register assigned to itself, `0;JMP` with another computation, `D=0;JMP`
where D is dead after the jump target), and every such claim is verified by running original and mutant on every
case and comparing all of memory, the cycle count and the stop reason. What survives is real and is listed with
a reason in `RESIDUAL` (20 survivors in 10 of the 14 programs, 3 in 3 of the 4 made-up ones): boundary mutants whose two branches agree on a tie, deleted
`@END` lines that work because A still holds END or because of a coincidence of addresses, one extra harmless pass
of a loop, an equally valid Fibonacci recurrence, and a private counter that is not part of the specification.
A survivor without a reason fails the test, and so does a documented survivor that has since been killed.
Observed kill rate over the mutants that are not provably equivalent: 94% to 100%; the test requires 90%.

## Tests

| File | What it proves |
| --- | --- |
| `alu.test.ts` | each of the 28 computations driven by its control bits equals plain arithmetic by name on edge values and 2000 seeded pairs; all 64 control combinations; flags; 9 wrong ALUs are caught |
| `isa.test.ts` | tables equal the specification tables; decode/encode/binary round trips on every word; all 1792 valid C words disassemble correctly |
| `golden.test.ts` | 71 hand-derived words (all 28 computations, all 8 destinations, all 8 jumps, `@0`, `@24576`, `@32767`, symbols) and 4 golden programs, against assembler, disassembler, decoder and plain-arithmetic oracles; assemblers with seven typical bugs (and one that numbers variables or labels wrongly) are caught |
| `memory.test.ts` | the map, every region boundary, faults, the screen layout against an independent 2-D model |
| `cpuStep.test.ts` | hand-derived steps, every jump against every ALU sign, reset, wrapping, purity, 1792 x 24 + 3000 random cases against the reference interpreter, 9 wrong steps are caught |
| `cpu.test.ts` | stepping, run/halted, breakpoints, the 4096-entry trace, reset/restart, snapshots, keyboard/screen, faults, 200 random programs against the reference, speed |
| `assembler.test.ts`, `loader.test.ts`, `programs.test.ts` | syntax, symbols, every diagnostic with line and column, round trips and 300 random programs, the `.hack` format, the program-test harness |
| `hdlChips.test.ts` | registration and pin tables, comb maps, each chip on its own, 600 random instructions against the reference, hand-written CPU/Computer sequences, Computer vs `HackComputer` on the 4 made-up programs and on the 14 solutions, 120 + 40 random programs against the reference and the emulator, wrong CPUs/Memories caught, speed |
| `hdlChips.engine.test.ts` | a Computer wired from CPU + Memory + ROM32K parts in the HDL engine: no loop error, runs programs like `HackComputer`, runtime notes, `describeChip`, the same wiring without a map is rejected, speed |
| `fixtures.test.ts` | for the 4 made-up programs and the 14 solutions: all families pass, hand-derived oracle values, wrong programs caught, scratch RAM and the ending contract, mutation testing |

## Performance (Node 24.19 on Windows 11, measured by the tests; the tests assert generous floors)

| Measure | Result | Floor asserted |
| --- | --- | --- |
| `HackComputer.run()` on a 4-instruction loop | about 27 M cycles/s (26.9 to 28.4 over runs) | 250,000 |
| `run()` with the halted check on every cycle | about 26 M cycles/s | 250,000 |
| `step()` returning a `TraceEntry` every cycle | about 11 to 13 M cycles/s | 100,000 |
| Computer chip through `tick`/`tock` | about 9.4 to 11 M cycles/s | 250,000 |
| Computer wired from CPU + Memory + ROM32K parts through `Machine.step` | about 1.5 to 1.7 M cycles/s | 100,000 |
| `assemble()` of a 32768-line program | about 50 to 62 ms (525 to 663 lines/ms) | under 3000 ms |

## Differences from `docs/NAND_COURSE_ARCHITECTURE.md` (all additions, none breaking)

* `TraceEntry` has three extra fields (`pcAfter`, `inM?`, `out?`); `run()` takes a third `options` argument;
  `assemble()` also returns `symbolTable`; `ProgramRunResult` has `stopReason`, `ranOffEnd`, `faults`,
  `diagnostics`, `screenNonZero`; `ProgramTest.run.stopWhenHalted` was added as the brief asks.
* `CPU.outM` is 0 for an A-instruction (the specification leaves it open) and `writeM` is 0.
* Diagnostics reuse `Diagnostic` from `hdl/types.ts`, so an editor can show them like HDL errors.
* The assembler accepts commutative spellings and permuted destination letters with a warning (see above).

## Open issues and limits

* `registerMachineChips()` has to be called by the integrator (see STATUS).
* Loading a program into a ROM inside an HDL machine (`machine.builtin("ROM32K").load(...)`) does not tell the
  machine its wires are stale: call `machine.eval()` afterwards, as `hdlChips.engine.test.ts` does. That belongs to
  `hdl/` (`Machine.builtin` could mark the machine dirty); it was not changed here.
* A `ProgramTest` holds one key code for the whole run; a test that must see a key go down and up in the middle of
  a run needs a different harness.
* The mutation survivors listed in `RESIDUAL` are documented, not eliminated: they are equivalent to the original
  for the program's specification, but a stronger specification (checking private variables) would kill some.
* `Screen` and `Keyboard` exist as separate reference chips for the course projects, but `Memory` and `Computer`
  hold their own screen and keyboard state and do not instantiate them.
