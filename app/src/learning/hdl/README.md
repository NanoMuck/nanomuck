# Chip description language engine (`app/src/learning/hdl/`)

The engine behind the in-IDE NAND-to-computer course: it reads a small chip description language, checks
it, flattens it to a netlist of Nand gates and flip-flops and simulates it with a two-phase clock. It
also runs test tables with explanations of failures, records waveforms (VCD), and exports a chip as
structural SystemVerilog with a self-checking testbench. Pure TypeScript, no dependencies, no DOM, no
`eval`. The design is in `docs/NAND_COURSE_ARCHITECTURE.md` (sections 2, 3, 9, 10); this file is the
maintainer documentation of what was built, in our own words. The language shares chip names, pin names
and widths with the public Hack platform so a learner can move between tools; the text and code are ours.

## STATUS

All ten deliverables of the `m2-wave1` HDL brief are done. Final state of this run:

| # | Deliverable | State |
| --- | --- | --- |
| 1 | `lexer.ts`, `parser.ts`, `parseChip` (ranges, recovery, 25+ error cases) | done, `parser.test.ts` (72 tests) |
| 2 | `elaborate.ts`, `loops.ts`, `library.ts` (width, slice and driver checks, per-pin loops, caps) | done, `elaborate.test.ts` (63) |
| 3 | `simulate.ts`, `netlist.ts` (flattened levelised netlist, typed arrays, `Machine`) | done, `simulate.test.ts` (52), `perf.test.ts` (19) |
| 4 | `builtins.ts`, `chips/*` (reference chips) | done, `builtins.test.ts` (61): independent oracles and mutants |
| 5 | `vectors.ts`, `mismatch.ts` (`runVectors`, `tableFromOracle`, `explainMismatch`) | done, `vectors.test.ts` (86) |
| 6 | `trace.ts`, `vcd.ts` | done, `trace.test.ts` (38), VCD round trip with an independent parser |
| 7 | `svExport.ts`, `svTemplates.ts` | done, `svExport.test.ts` (80); designs and benches are executed by `svSim.ts` |
| 8 | `index.ts`, `describe.ts` | done |
| 9 | `testChips.ts`, `svSim.ts` (tests only) | done (small circuits made up for the tests, with faulty variants, and a simulator for the SystemVerilog that the exporter writes) |
| 10 | this README | done |

Extra: `integration.test.ts` (6 tests) wires the reference CPU, Memory and ROM32K of `machine/` into a
computer in the chip language and runs assembled programs on this engine; `fuzz.test.ts` (4) damages
correct chips thousands of ways and demands diagnostics, never exceptions; `random.test.ts` (5) generates
400 random well-formed circuits (random bus slicing, constants, fan-out, DFF feedback, nested learner chips)
and compares them cycle by cycle with an independent interpreter.

Checks that were run: `cd app && npx vitest run src/learning/hdl src/learning/nandCore.test.ts` gives
516 tests in 13 files, all passing (27 of them are the untouched `nandCore.test.ts`). Where the course
solutions are not there, 60 of them are skipped; `npx tsc -b
--pretty false --force` shows no error in `hdl/` (the other agents' files under
`components/` and `ide/` had errors of their own while this ran). Real Verilator and Yosys runs of the
SystemVerilog output are left to the integrator (no EDA tool was run here).

## Files

| File | Role |
| --- | --- |
| `types.ts` | Shared types (`PinSpec`, `Diagnostic`, syntax tree, `BuiltinChip`, `BuiltinInstance`, `Limits`), the registry (`registerBuiltin`, `getBuiltin`) and `HdlError` |
| `lexer.ts`, `parser.ts` | Source text to a tree with source ranges; recovers from errors and reports several |
| `library.ts` | `makeLibrary({ learner, prefer })`: learner source plus reference chips, parsed lazily |
| `elaborate.ts`, `elabTypes.ts` | Checks a chip and everything it uses; produces an immutable, fully resolved `ElabChip` |
| `loops.ts` | Per-pin combinational loop search and the derived dependency map of a chip |
| `netlist.ts`, `wires.ts` | Flattening into typed arrays, levelisation, the schedule |
| `simulate.ts` | `Machine`: pins, eval, tick, tock, step, reset, trace, record, built-in access |
| `builtins.ts`, `chips/*` | The primitives `Nand`, `DFF` and the reference chips |
| `vectors.ts`, `mismatch.ts` | Test tables, `runVectors`, `tableFromOracle`, failure explanations |
| `trace.ts`, `vcd.ts` | Hierarchy traces, pin paths, `Recorder`, VCD text |
| `svExport.ts`, `svTemplates.ts` | SystemVerilog export, RTL templates, testbench generator |
| `describe.ts`, `bits.ts`, `index.ts` | Chip descriptions for panels, bus helpers, public API |

## Language reference

```
CHIP Name {
    IN a, b[16], sel;      // widths are written after the name: 1..32 bits
    OUT out[16];           // OUT may be empty:  OUT ;
    PARTS:
    Not16(in=b, out=nb);
    Mux16(a=b, b=nb, sel=sel, out=out);
}
```

* Keywords `CHIP IN OUT PARTS` are upper case; `true` and `false` are constants. Comments are `// ...` and
  `/* ... */`. Names are `[A-Za-z_][A-Za-z0-9_]*`; a chip, pin or net cannot be called a keyword or a
  constant. A file holds exactly one chip. Source up to 64 KiB. CRLF, lone CR and a byte-order mark are fine.
* A part is `Chip(pin=net, pin[3]=net, pin[0..7]=net[8..15], ...);`. Ranges are inclusive, bit 0 is the least
  significant bit, and a pin or a net may be sliced on either side of `=`. Both sides must have the same
  number of bits.
* `true` is all ones and `false` is all zeros, as wide as the pin they feed (`Or16(a=true, b=false, ...)`,
  `a[0..7]=true, a[8..15]=false`). They cannot be sliced and cannot be connected to an output pin.
* Every input pin of a part must be connected, every bit exactly once, possibly in pieces. Output pins may be
  left unconnected, and may fan out: `Not(in=a, out=x, out=o, out=y)`.
* **Internal nets** exist because a part output is connected to them. `out=sum` makes `sum` as wide as the
  output pin; `out[0..7]=lo, out[8..15]=hi` makes two 8-bit nets; `out=n[0], ...` and `out[0..7]=n[0..7]`
  build one net bit by bit or slice by slice (its width is the highest bit driven plus one, and a bit that is
  read but never driven is an error). **Internal nets may be sliced when read** (`sum[4..11]`), decided and
  tested; a slice must have the width of the pin it feeds.
* A chip's own `OUT` pins can be read by its parts; its `IN` pins can feed any number of pins and cannot be
  driven. Every bit of every `OUT` pin must be driven by exactly one part output (partial drives such as
  `out[0..14]=...` plus `out[15]=...` are fine; a missing or doubly driven bit is an error).
* Order of parts does not matter. Recursion (a chip containing itself, directly or through others) is an
  error. A learner chip may not be called `Nand` or `DFF`.
* Caps (all configurable through `Limits`): source 65,536 characters, 512 parts per chip, 32 levels of
  learner chips, 250,000 leaf instances after expansion (checked by counting, before anything is
  flattened), and a wall-clock budget of 250 ms per `runVectors` call.
* Not supported on purpose (each gives its own message): `BUILTIN`, `CLOCKED`, lower-case keywords, several
  chips in a file, `IN` after `OUT`.

Parts of the language that are only about names: pins and nets share one namespace per chip; a part may be
given the name of a reference chip (`Mux`) or of the learner's own chip of the same name
(`makeLibrary({ learner, prefer })` decides: `"learner"` (default) uses the learner's chip, `"builtin"` uses
the reference chip, so a project can be tested before the chips it needs are finished; `Nand` and `DFF`
are always the primitives).

## Semantics

Two-phase clock, authoritative. Bus values are non-negative integers below `2^width` (up to 32 bits).

| Call | Effect |
| --- | --- |
| `eval()` | Settle all combinational logic from the inputs and the current state. Changes no state. |
| `tick()` | Rising edge: every clocked part samples its **current inputs** (settled first, if an input changed) into a pending slot. Outputs of clocked parts still show the old value. |
| `tock()` | Falling edge: every clocked part's output becomes its sampled value, then the logic settles. Counts a cycle if a tick came first. A tock without a tick changes nothing. |
| `step()` | `tick(); tock()`. |
| `reset()` | Power-up state: all inputs 0, every flip-flop and every built-in's state 0, cycle 0, clock low. |

* `DFF`: `out(t+1) = in(t)`; state starts at 0. `Bit`, `Register`, `RAM*`, `PC` follow the same rule
  (`Bit`: `out` becomes `load ? in : out` after the tock; `PC`: reset beats load beats inc).
* Changing an input between a tick and a tock is not an error: it moves the combinational outputs shown
  after the tock but not what was sampled at the tick. Reading a pin (`get`) settles pending input changes.
* **Per-pin dependency.** Loop detection works per output-to-input pair, not per chip. Each chip has a map
  "output pin -> input pins it reads without waiting for a clock edge". `DFF.out`, `Bit.out`,
  `Register.out`, `PC.out` read nothing; `RAM*.out` reads `address` only (the read is combinational, the
  write is clocked); a purely combinational built-in omits `comb` and then every output reads every input;
  a learner chip's map is **derived from its parts** (inputs that can reach each output through
  combinational edges). A loop is an error only when a path of combinational edges closes on itself, so
  `CPU.outM -> Memory.in ... Memory.out -> CPU.inM` is accepted, while a RAM whose `address` is computed
  from its own `out` is rejected, with the cycle spelled out (`Combinational loop: a -> b -> a.`, and a hint
  naming the parts). The graph has one node per net **bit**, so a ripple-carry chain through one bus is not a
  loop.
* A built-in's `eval` may be called once per group of outputs that share the same combinational inputs, so
  an output must depend only on the inputs listed for it in `comb` plus its state.
* After changing a built-in's state directly (loading a ROM, poking a RAM through `machine.builtin(path)`),
  the machine settles again at the next read, `eval`, `tick` or `tock`.
* Out-of-range RAM addresses, a built-in that returns no number for an output and similar runtime problems are
  **notes** (`machine.notes`, `machine.diagnostics()` as warnings with code `run.note`), not exceptions; each
  distinct note is kept once, up to 100. Mistakes in the chip description are never thrown; they come back as
  `Diagnostic`s. API misuse (an unknown pin name, a value that does not fit a pin) throws `HdlError` with a
  plain-English message and a hint.

## API (`index.ts`)

```ts
const lib = makeLibrary({ learner: { Not: "CHIP Not {...}" }, prefer: "learner" });
const { machine, diagnostics } = Machine.build(sourceOrChipDef, lib, limits?);   // machine is absent on errors
machine.set("a", 5); machine.eval(); machine.get("out");  // pins, internal nets, "out[0..3]", "Top/2:Mux16/sel"
machine.tick(); machine.tock(); machine.step(); machine.reset();
machine.cycle; machine.phase; machine.clocked; machine.inputs; machine.outputs; machine.internalNets; machine.stats;
machine.trace({ maxDepth? });                 // hierarchy of parts with pin values (TraceNode)
const rec = machine.record(["out", "c1", "Add4/0:FullAdder/sum"]);  // Recorder; toVcd(rec); rec.toTable("hex")
machine.builtin("ROM32K")?.load(words);       // reach a built-in instance by path or unique chip name
machine.notes; machine.diagnostics();         // runtime notes

runVectors(machine, table, { budgetMs, maxFailures, maxRows, stopOnFailure });        // VectorResult
tableFromOracle({ inputs, outputs, oracle, mode: "exhaustive" | "directed" | "seeded-random", seed, count, clocked });
explainMismatch(rowResult, widthsByInput);    // plain-English text for a failing row
exportSystemVerilog("Add4", lib);             // { files: [{ path, text }], diagnostics, top, clocked, clockPort }
generateTestbench(table, "Add4", { clockPort });                                       // self-checking bench
registerBuiltin(chip); getBuiltin(name); describeChip(name, lib?);
```

**Pin paths.** `Top/2:Mux16/sel` is the pin `sel` of part 2 (a `Mux16`) of chip `Top`. Parts are anonymous in
the language, so a part is named by position and chip. The leading chip name is optional, and each segment
can be `2:Mux16`, `2`, `Mux16`, `mux16`, `Mux16#2` (the second Mux16) or a unique prefix (`Reg`). Matching
never guesses between several candidates; the error lists them. A pin can be sliced (`sum[0]`,
`out[8..15]`). On the top chip the pin can also be an internal net.

**Vector tables.** `{ inputs, outputs, clocked, rows: [{ set, step?, expect, note? }], coverage, coverageNote?, seed? }`.
A row sets inputs (inputs it does not set keep their value), performs its step (`eval`, `tick`, `tock` or
`step`; the default is `eval`, or `step` for a clocked table) and checks the outputs it lists. `runVectors`
resets the machine first, so a result never depends on earlier use, runs every row (so every failure is
reported), and respects a time budget. Table problems (unknown pin, width mismatch) are `vectors.*`
diagnostics and stop the run; unused chip pins are warnings. A failing row carries the inputs, expected and
actual values per pin in binary, decimal and signed, the differing bit positions, and at most two likely
causes. Causes are heuristics over **whole-run patterns** and are phrased as "looks like": an output that was
0 or all ones in every row, a clocked output that never changed or shows every row one cycle late, an output
that is an exact copy of another output or (one bit: in every row; a bus: in every failing row, or a
non-zero 8-bit-or-wider value in this row) of an input, an inverted bus, two swapped bits, a bus shifted,
rotated, reversed or byte-swapped, a bus equal to the previous row, off by one, or only one lane wrong. A
single wrong bit is "the opposite" by definition, so that is only reported when every row was inverted.
Silence is preferred to a misleading cause.

**Coverage is stated honestly.** `tableFromOracle` with `mode: "exhaustive"` enumerates every combination
(first pin most significant) only while there are at most `maxExhaustiveBits` (16) input bits and the table
is not clocked; otherwise it downgrades (to seeded-random, or to directed for a clocked chip) and the
`coverageNote` says so. `runVectors` re-checks any "exhaustive" claim (`isExhaustive`) and reports the
coverage the rows really have.

**VCD.** `toVcd(recorder)` writes IEEE 1364 text: `$timescale 1ns`, one time unit per sample (each `eval`,
`tick`, `tock` or `reset` is a sample), buses as vectors, a synthetic clock `clk` that is high between a tick
and the next tock (renamed `sb_clk` if a recorded top-level pin is called `clk`), parts in nested scopes
named like `p2_Mux16`, no date or other run-dependent text. A final `#time` marker closes the file.

**SystemVerilog export.** One file per module, file name = module name: `Nand.sv` (`assign out = ~(a & b)`),
`DFF.sv` (`always_ff @(posedge clk) state <= in`, state initialised to 0), reference chips used (pure
combinational ones expanded from the RTL template table in `svTemplates.ts`), then the learner chips leaves
first and the top last. A chip that contains a flip-flop anywhere gets one clock input, first in the port
list, passed down to exactly the clocked parts; its name is `clk` unless the chip already uses that name
(then `sb_clk`; `SvExport.clockPort` says which). Bus slices are part-selects and concatenations (most
significant part first), constants are sized literals (`16'hffff`), unconnected outputs are `.pin()`, an
output pin used twice goes through a local wire. Names that are SystemVerilog keywords get a trailing
underscore (`svName`). Reference chips that keep state (`Bit`, `Register`, `RAM*`, `PC`) are refused with
`export.clocked-builtin` and a hint to build them from `DFF`. The design files have no delays, no `initial`
and no latches, and carry `verilator lint_off` pragmas for the benign warnings. `generateTestbench` writes a
self-checking bench: it applies each row, waits `#1`, compares each expected output with `!==`, calls
`$fatal` on the first mismatch, prints `PASS: <chip> <n> vectors` and dumps a VCD. A `tick` row is checked
just before the rising edge and the following `tock` row after the falling edge (so the bench agrees with
the simulator); a tick that is not followed by a tock is refused, because synchronous RTL has no state
between the two. The bench uses delays (settling and clock toggling): run it with Icarus Verilog or
Verilator 5 with `--timing`.

## Error catalogue

Every `Diagnostic` has `severity`, `message`, `line`, `column` (1-based; 0 when it is about the whole chip),
optional `hint`, `endLine`/`endColumn` (exclusive), `chip` (the chip whose source the position refers to)
and a stable `code`. Messages are plain English and end like sentences.

| Code | Meaning |
| --- | --- |
| `lex.unterminated-comment`, `lex.bad-name`, `lex.unexpected-character`, `lex.too-many` | A `/*` never closed; a name that starts with a digit; a character the language does not have (such as a pasted non-breaking space); too many lexical errors |
| `parse.empty`, `parse.expected-chip`, `parse.expected-name`, `parse.reserved-name`, `parse.expected-brace-open`, `parse.unclosed-chip`, `parse.second-chip`, `parse.trailing` | The shape of the whole file: missing `CHIP`, name, braces, text after the chip, a second chip |
| `parse.section-order`, `parse.duplicate-section`, `parse.unsupported-keyword`, `parse.expected-section`, `parse.expected-colon`, `parse.expected-parts`, `parse.section-in-parts` | The `IN`, `OUT`, `PARTS:` sections |
| `parse.expected-pin-name`, `parse.expected-comma`, `parse.expected-semicolon`, `parse.duplicate-pin`, `parse.bad-width`, `parse.width-range`, `parse.expected-width`, `parse.expected-bracket` | Pin lists and declared widths |
| `parse.expected-chip-name`, `parse.expected-paren-open`, `parse.expected-paren-close`, `parse.expected-equals`, `parse.expected-net`, `parse.const-slice` | A part and its connections |
| `parse.expected-bit`, `parse.bad-index`, `parse.backwards-range` | Subscripts and bit ranges |
| `parse.too-large`, `parse.not-text`, `parse.too-many-errors` | Source over the cap, not text, more than 50 errors (the report ends with a note) |
| `elab.unknown-chip`, `elab.unknown-pin`, `elab.duplicate-pin`, `elab.primitive-name` | Names that do not resolve; the primitives cannot be redefined |
| `elab.width-mismatch`, `elab.slice-range` | Both sides of `=` differ in width; a bit or range that does not exist |
| `elab.pin-twice`, `elab.input-unconnected` | An input pin bit connected twice or not at all (the message names the bits) |
| `elab.undriven`, `elab.multiple-drivers`, `elab.output-undriven`, `elab.drives-input`, `elab.drives-constant` | Driver analysis: a net read but never driven; a bit driven by two parts; a bit of the chip's own `OUT` pin that nothing drives; a part driving an input of the chip or a constant |
| `elab.recursion`, `elab.comb-loop` | A chip containing itself (the circle is spelled out); a combinational loop (the cycle is spelled out) |
| `elab.chip-has-errors`, `elab.too-deep`, `elab.too-many-parts`, `elab.too-big` | A used chip has errors; the caps |
| `elab.unused-input`, `elab.unused-net` | Warnings: nothing reads an input; a net is driven and never read |
| `library.not-text`, `library.primitive-name`, `library.name-mismatch` | A library entry that is not text, called `Nand` or `DFF`, or whose `CHIP` name differs from its key |
| `build.failed`, `run.note` | Flattening failed (for example too many gates); a runtime note (warning) |
| `vectors.unknown-input`, `vectors.unknown-output`, `vectors.width-mismatch` (errors), `vectors.unused-input`, `vectors.unchecked-output` (warnings) | A test table that does not fit the chip |
| `export.unknown-chip`, `export.reference-top`, `export.clocked-builtin`, `export.unsupported-builtin` | SystemVerilog export refusals |
| `bench.empty`, `bench.too-large`, `bench.half-cycle`, `bench.clock-port-conflict` | Testbench refusals |

A used chip's errors carry its own name in `chip`, so a UI can open the right file; an error in a chip a part
depends on is reported once there and once, briefly, at the part (`elab.chip-has-errors`).

## Adding a built-in

A reference chip is a `BuiltinChip` given to `registerBuiltin`; registering a name again replaces it for later
builds. `Nand` and `DFF` cannot be registered over, a name must be an identifier that is not a keyword,
pins need distinct valid names and widths of 1..32, and `comb` may only mention real pins; otherwise
`registerBuiltin` throws an `HdlError` that says what is wrong.

```ts
registerBuiltin({
  name: "Parity8", clocked: false,
  inputs: [{ name: "in", width: 8 }], outputs: [{ name: "out", width: 1 }],
  doc: { summary: "1 when an odd number of the eight input bits are 1.", pins: { in: "Eight bits.", out: "The parity." } },
  create: () => ({ eval: inputs => ({ out: popcount(inputs.in) & 1 }) }),
});
```

* A purely combinational chip leaves `comb` out. A chip with state sets `clocked: true`, gives `comb` for
  every output that does not read all inputs (`{ out: [] }` for a register, `{ out: ["address"] }` for a RAM),
  and implements `tick(inputs)` (sample into a pending slot) and `tock()` (commit), plus `reset()`.
* `eval(inputs)` returns a record of output values. It must not change state, and an output may depend only
  on the inputs `comb` lists for it, plus state. Return numbers; a missing output becomes 0 with a note.
* Raise a runtime problem with `this.report?.("message")` instead of throwing: the machine installs `report`
  on every instance and records a note with the part's path.
* Give instances extra methods for tools (`load(words)`, `peek(address)`); `machine.builtin(path)` returns the
  instance. `machine/hdlChips.ts` registers `ROM32K`, `Screen`, `Keyboard`, `Memory`, `CPU` and `Computer`
  this way.
* To make a combinational chip exportable, add its RTL statements to `SV_COMBINATIONAL_TEMPLATES`
  (`svTemplates.ts`). The tests require a template for every combinational reference chip and compare it
  with the TypeScript behaviour.

## Performance notes (measured)

Node 24.19, Vitest 5.0.1, Windows 11, run by `perf.test.ts` and `integration.test.ts`
(`npx vitest run src/learning/hdl/perf.test.ts --silent=false` prints the numbers).

| Measurement | Result |
| --- | --- |
| Ring of 256 cells made up for this test: 1,536 Nand, 256 DFF, 1,810 wires, 5 levels | between 119,000 and 254,000 full tick+tock cycles per second with new inputs every cycle (the best of three tries in each of six runs of all course tests on 2026-12-19, with other work on the same PC) |
| Accumulator datapath built from course solutions (measured only where they are there): 1,485 Nand, 64 DFF, 1,574 wires, 87 levels | **about 262,000 full tick+tock cycles per second** with new inputs every cycle (three runs: 261k, 263k, 252k); about 746,000 per second when the inputs do not change. The architecture target is 20,000; the test asserts that floor |
| The same, as gate evaluations | about 1.0 billion Nand evaluations per second |
| Netlist of reference chips (ALU, Register, RAM8, PC, Mux16) | about 365,000 cycles per second |
| `CPU` + `Memory` + `ROM32K` of `machine/` wired as a computer | about 1,145,000 cycles per second |
| Build time (parse, elaborate, flatten), median of 25 | in the same six runs: Sub4 0.34 to 0.68 ms, Down4 0.42 to 1.01 ms, the whole ring of 256 cells 1.67 to 3.82 ms; of the course solutions, measured earlier: Add4 0.23 ms, Counter4 0.33 ms, a 16-bit ripple adder (240 Nand) 0.37 ms, a 16-bit register 0.23 ms, the whole 1,485-Nand CPU 1.9 ms. The budget for a typical chip is 20 ms |

Why it is fast: elaboration expands the hierarchy once into one levelised netlist. Every net bit is one byte
in a `Uint8Array`; a connection between a chip and its part is the same wire (union-find), so hierarchy costs
nothing at run time. Nand gates are sorted by level into contiguous runs, so a settle is one tight loop
(`w[out] = (w[a] & w[b]) ^ 1`); DFFs are two parallel arrays (sample, commit). Buses exist only at the
edges (machine pins, pins of built-in parts), where bits are packed into numbers of up to 32 bits. A
built-in part is evaluated in groups of outputs with the same combinational inputs, which keeps a RAM or a
CPU inside a feedback loop without a false cycle. Settling is lazy: setting an input only marks the machine
dirty. The remaining cost is per call to a built-in `eval`, which builds an input record; making that
allocation-free would speed up netlists with many built-in parts, but the course targets are met by a wide
margin, so it was not done. Hierarchy information (paths, nets of every chip instance) is kept beside the
arrays, which is what `trace()`, `get("Top/2:Mux16/sel")` and `record()` use.

## Decisions and deviations from the architecture document

* The document's `build(source | ChipDef, library, limits?)` takes `Partial<Limits>`; `exportSystemVerilog`
  also takes a `ChipDef` or source text (a string containing whitespace or `{`) as `top`, and `describeChip`
  takes an optional library. All additions; nothing the document lists was changed.
* `Machine` has extras the panels need: `internalNets`, `phase`, `stats`, `notes`, `readInputs()`,
  `readOutputs()`, `builtins()`, `stopRecording()`.
* Internal nets **may be sliced** (the brief asked to decide): they are ordinary nets with a width.
* Values are validated at the machine's pins (`set` rejects a value that does not fit); the outputs of a
  built-in are masked to the pin width, so an over-wide result wraps instead of failing.
* A failing test row gets its likely causes from patterns over the whole run, worked out after the run
  (the architecture document only asks for causes "derived from the pattern").
* `DFF` and the reference memory chips update on `tock`, per the document; the SystemVerilog `DFF` updates on
  the rising edge, so a testbench step (rise, fall, check) shows the same values as `step()`.
* Machine chips (`CPU`, `Memory`, `Computer`, `ROM32K`, `Screen`, `Keyboard`) are not here; `machine/` owns
  them and registers them through `registerBuiltin`. `builtins.ts` imports only `machine/alu.ts`, for `ALU`.
* The VCD clock is synthetic (high between a tick and the next tock); the DFF modules of the export use the
  real rising edge.

## Tests

`parser.test.ts` (lexer, accepted language, 50 distinct error cases with exact line and column, recovery,
caps), `elaborate.test.ts` (elaboration errors with positions, slices and widths, library resolution, per-pin
loops, caps), `simulate.test.ts` (truth tables from hand-written tables, clock semantics, built-ins inside
learner chips, pin validation, runtime notes, determinism), `builtins.test.ts` (every reference chip against
independent oracles: exhaustive up to 8 input bits and for the 16-bit unary chips, seeded random otherwise;
the ALU by name and bit by bit; registers, RAMs and the PC against models; mutants that must be caught),
`vectors.test.ts` (tables from oracles, coverage honesty, the runner, failure explanations and their causes,
exact golden text for explanations), `trace.test.ts` (traces, pin paths and their error messages, the
Recorder, golden VCD files and a VCD round trip), `svExport.test.ts` (golden module text, structure rules,
keyword and clock-name handling, templates against the TypeScript chips, refusals, testbench text, and the
bench executed against the exported design and cross-checked with `runVectors`), `perf.test.ts`,
`integration.test.ts`, `fuzz.test.ts`, `random.test.ts` and `smoke.test.ts`.

Independence of the oracles: expected values come from hand-written tables, plain integer arithmetic,
bit arrays and models written in the test files, never from helpers of the code under test (the ALU test does
not import `machine/alu.ts`). Random inputs use a generator of the tests' own with fixed seeds; the engine
itself uses `mulberry32` only for seeded vectors. Circuits that solve an exercise
of the course are not part of the public source: `../testSolutions.ts` looks for them, and a test that needs one
is skipped when they are not there. The other tests use the circuits of `testChips.ts`.

## Limitations and open issues

* The SystemVerilog output has been executed only by the small simulator of `svSim.ts`
  (written from the language rules, covering exactly the subset the exporter writes). Verilator lint and
  Yosys synthesis of the files, and a run of the bench in a real simulator, still have to be done.
* Reference memory chips (`Bit`, `Register`, `RAM*`, `PC`) are not exportable; the learner builds them from
  `DFF` first. A table that checks outputs between a tick and something other than a tock cannot be a bench.
* An exported chip that has two pins whose names collide after keyword renaming (`input` and `input_`) gets
  the second pin renamed by the exporter, which `generateTestbench` does not know about.
* `Machine` has no per-call time budget for `step()` loops; only `runVectors` enforces the 250 ms default.
* The reference `Computer` chip of `machine/` (it has only a `reset` input) is not exercised here;
  `integration.test.ts` runs `CPU`, `Memory` and `ROM32K` wired together instead (the wiring is one of the solutions, so it is skipped without them). The capstone's memory system and
  the Hack machine chips are the machine agent's work.
