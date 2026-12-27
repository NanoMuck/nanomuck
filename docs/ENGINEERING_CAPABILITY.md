# Engineering expansion status

This is a capability inventory, not a claim that the complete expansion is done.

## Native RTL lint

Open a digital project and select Characterization & signoff > Run RTL lint.
The daemon runs Verilator `--lint-only --timing -Wall -Wno-fatal` against the
declared design sources and top module, not the simulation testbench. It does
not compile a simulator or modify RTL. Warnings are reported, not suppressed.

The cancellable job streams native output and exposes `rtl-lint.json` inside
the IDE, including diagnostic source locations, tool version and exit code.
An executed lint job may succeed with warnings; the report then explicitly has
`passed: false` and `status: warnings`. Fatal tool errors fail the job and retain
the diagnostic artifact. The usual job input fingerprints bind the run to its
source files. This does not prove CDC/reset safety, equivalence or formal properties.

API: POST `/api/v1/engineering/rtl-lint` with `descriptorPath`, using the same
job listing, cancellation and artifact endpoints as simulation.

## Digital verification workflows

The Characterization & signoff panel now includes all six digital entry points:
lint, bounded assertions, reference equivalence, clock/reset review, draft
constraints and detailed timing-path exploration. Create a **Digital verification
lab** from File > Examples to try the independent adder specifications.
Use Tiny8 for sequential clock/reset review and constraint drafts.

Add `digitalVerification` to the project file to configure proofs:

```json
{
  "digitalVerification": {
    "formal": {
      "sources": ["src/design.sv", "formal/harness.sv"],
      "top": "harness",
      "depth": 20
    },
    "equivalence": {
      "referenceSources": ["reference/design.sv"],
      "referenceTop": "reference_top"
    }
  }
}
```

Formal runs use native Yosys SAT and immediate assertions supported by its
frontend, also in clocked blocks (`always @(posedge clk)`). They require at least
one assertion and satisfiable harness assumptions.
No initial-zero assumption is invented. Success means assertions hold through
the configured 1–100 clock edges in default bounded mode. An assertion in a
clocked block is judged one step after its clock edge, so the solver gets one step
more than configured. Explicit `mode:
"induction"` requests temporal induction, which covers every step from the first
one on; only a successful native induction result establishes that proof. A design with several clocks
uses Yosys clock-to-logic conversion (`clk2fflogic`), not physical clock timing analysis: with
`multiclock: true`, and by itself whenever the design needs it (below). The report records the mode,
bound and assumptions; counterexamples and native
logs remain accessible even when a job fails. The counterexample lists the signals of the
design first; `tool_internal` holds what Yosys made, and `counterexample.raw.vcd` in the run
folder is the file as Yosys wrote it. Unsupported SAT cells fail rather
than being ignored. This is not a complete SVA/SymbiYosys workflow.

A proof ends in one of four ways, and `errorDetails.category` of the job says which:

| Ending | Category | What it means |
|---|---|---|
| Proven | none, the job succeeded | Every rule holds for the configured steps, or with induction for all time |
| Rule broken | `rule_broken` | There is a case that breaks a rule. The message names its file and line |
| Not decided | `not_decided` | The time (60 s for one question, 300 s for all) or the solver's size limit was reached. The message says in how many steps no mistake was found; the job stays failed, and the Overview shows it as something to look at (`review`), not as a failure |
| Not checked | `not_checked` | The tool could not read or handle the design, it gave a warning that is not known to be harmless, there is no rule, or the assumptions exclude every case. This says nothing about the design |

`formal-report.json` lists every `assert` (`rules`), `assume` (`assumed`) and `cover` (`covers`) with
file, line and text, and in `holdsForSteps` how far the rules hold. The solver is asked about 2 of its own
steps, 4, 8, 16 and so on, each time from the first one on, so an unfinished proof still has this number.
When a rule is broken, it is asked about the steps in between: the counterexample is as short as it can be.

- **Only what is known to be safe can be proven.** The check knows the kinds of lines and marks in the text
  (`proof_tree.py`, from the syntax tree that Yosys writes), the cells that Yosys makes (`proof_cells.py`) and
  the warnings (below) for which a proof and a simulation agree. Everything else is a doubt.
- **"Proven" needs a clean reading.** `proof_warnings.py` lists the Yosys warnings that cannot hide a broken
  rule, each with the reason. Any other warning, a file that cannot be read back, and each point below that
  is called a doubt makes "not checked" the best possible answer, with its place and a plain sentence, or
  with the original line when it is not known. A broken rule stays "rule broken", and the doubt stands in
  `notes` beside it.
- **What holds for N steps:** after N clock edges at most, no `assert` in a clocked block is broken at one
  of these edges, and none without a clock is broken before, between or after them. A way that an `assume`
  ends later still counts up to this point. `solverSteps` is the number that the solver needed for it: N + 1
  with one clock and 2 N + 1 with several, because an edge there takes a step with the clock low and one with
  the clock high. With an asynchronous reset or a latch there are at least 2 (N + 1): between two edges there
  is a step in which it can change. All resets that can be on together need one such step; each latch, and each
  reset that cannot be on with the others, needs one more.
  With several clocks each one ticks at its own time, and every order of N edges is looked at. Edges of
  several clocks at the same moment are one step.
- **Several clocks are found in the design** that Yosys has read, not in its text (`proof_design.py`): more
  than one clock signal, both edges of one clock, a clock that a gate or a register makes, a clock that is
  also used as a value. Then every clock ticks at its own
  time, also without `multiclock`, and `severalClocks`, `clocks` and `notes` say so. Each clock must be able
  to tick under the assumptions; one that they stop makes "not checked", one that they make slower stands in
  `slowClocks` and asks for a review.
- **One clock with an asynchronous reset or a latch** ticks by itself, and the reset or the latch can change
  at any time, also between two edges. A note says so. Each further latch makes the proof longer.
- **These are doubts, because a simulation and the gates can differ** (each names its line): a register that
  loads a changing value without its clock, or that has a set and a reset without a clock; `=` and `<=` for one
  signal in one block; a value that one block sets with `=` and another block or a rule uses at the same edge;
  two blocks that can write one word of a memory at the same moment; latches that take values from one another; a latch
  whose value is also used in a line below in its block; a list behind `@` that lacks a signal, or
  `always @(clk)` without `posedge`; a function that uses a signal of the module; a value that a block without
  a clock uses before it sets it; a part of a signal that can lie below bit 0; `===` with z; `bind`; a
  `(* blackbox *)` module and any other mark that changes the design.
- **A clock that a register makes** (a divider) and a value that changes at the same moment are a doubt when
  a register takes this value over: a simulation takes the new value, a chip can take the old one.
- **A rule in the reset part** of a block with an asynchronous reset is a doubt. Behind `else` it is judged,
  with the `if` around it.
- **Unknown values (x)** are free: a rule has to hold for a 0 and for a 1 wherever a place outside a vector,
  a division by zero, a signal that nobody sets, a wire that nobody drives (`1'bz`) or two branches of a
  `unique case` at once give x. Only a design with `===` or `!==` gets x itself: there a register without a
  start value begins with x, as in a simulation. A `default` branch that only x can reach is not looked at. When the
  first condition of a `unique case` is always true in the text itself, Yosys takes that branch, as a
  simulator does.
- **Start values** of registers and memories in the text count, from single lines and loops in an `initial`
  block and from `$readmemb` and `$readmemh`. A chip has none when the power comes, so the result lists them
  (`startValues`). A register without one can have any value at first, also in a cover line. Two different
  start values for one register are a doubt.
- **Data files** give what a simulation loads (`proof_source.py`): words in any order with `@`, the last one
  wins when a word comes twice, and a file that is loaded below a loop wins over the loop. The file itself is
  not changed. A file that is loaded only if a signal says so is a doubt.
- **Delays** (`#20`) are a doubt: a proof knows no time, and Yosys leaves them out without a word. Only a
  delay behind the arrow of a register (`q <= #1 d;`) in a clocked block is harmless, and a note names it.
- **A signal that two parts of the design set** ends as "not checked", also when one of them is a constant:
  the solver would look only at the cases in which both agree. This includes a bus with several `1'bz`
  drivers.
- **Induction** begins at any step, with every register at 0 or 1 (`sat -tempinduct-def`; with a comparison
  that asks for x `-tempinduct`). The first step is marked by a register of its own. When the assumptions let
  no case run for 32 steps more than configured, the rules are not proven for all time, but "not checked":
  behind the end of every case nothing can break a rule.
- **Rules that the proof does not see** stand in a note with their lines: a rule in a module that the design
  does not use, or one that a `generate` line leaves out.
- **Right, and still not proven** (rare, the check is only too strict there). These can end as "rule broken",
  although a simulation finds nothing: a task without `automatic` that keeps its variables, an open clock port,
  and a part of a signal on the left side that reaches below bit 0 (a note names it). These end as "not
  checked": a calculated address into an array of wires, a register with a set and a reset without a clock that
  are never on together, a register that loads a changing value without its clock while this value stands still,
  and a latch that the clock opens and a register with the same clock reads.
- **A signed calculation at a port with more bits** is filled with its sign, as the language says. The simulator
  Icarus fills it with 0 there: give the result to a signed signal first, then both do the same.
- **What Yosys cannot read** ends as "not checked" with its own words: a `while` loop in a block, `return` in a
  function, `inside`, concurrent assertions (`assert property (@(posedge clk) ...)`), a memory with the name of
  its module.
- **With `multiclock`** all bits that go from one clock to another arrive at the same moment. The proof does
  not show that a crossing is safe.
- **A block with `always @*`** counts as run from the first moment on. A simulation runs it only when something
  that it reads changes for the first time; `always_comb` runs at once there too.
- An `assume` in a clocked block is judged at the clock edge, a rule without a clock at once. So
  `always @(posedge clk) assume (!bad);` does not protect `always @* assert (!bad);`: put both into the same
  kind of block.
- **Memories** become registers, one for each word (`memory_map -formal`). Contents from `$readmemb` and
  `$readmemh` count; a word that no file fills is free and can break a rule. An address that goes past the
  last word reads any value, and a write there changes any word or none; a note names such a memory. When
  Yosys makes single registers of a memory (one with an asynchronous reset for its words, or an array of
  wires), an address with more bits than the words need is a doubt. More than 16,384 bits of memory are refused before the solver starts, with the name
  and the size of the largest one. A `case` with many entries is a memory for Yosys; it is called "the table
  in FILE, line N".
- **Cover lines** and the `if` around each rule are looked for after the proof, within the steps that are
  proven and at most two minutes. A cover line is reached, not reached within N steps, not decided, or
  not checked when a rule is broken. `tried: false` marks a rule that holds only because its case never
  came up. Both ask for a review: such a proof is not shown as passed.
- `$display` and its relatives are left out of the proof.

Equivalence reads an independent reference and the current design, flattens
them, constructs native `$equiv` cells and uses simple SAT plus induction checks.
At least one comparison cell is required, and unproven cells fail the job. This
default workflow is reference RTL versus current RTL. Optional `candidateSources`,
`candidateTop` and project-local `cellModels` support explicit netlist candidates;
the user must supply faithful functional models. Native SKY130 tests now map the
adder using the installed HD Liberty, generate its functional models, prove the
correct candidate and reject a deliberately faulty candidate. This validates
combinational adder and enable-counter coverage with asynchronous and synchronous
reset. Positive and faulty candidates are tested. This is not every sequential
cell or memory. Both sides use explicit `async2sync` sampling semantics; this is
functional equivalence, not analog reset recovery/removal verification. Cells without
functional definitions remain unsupported, never implicitly approved.

Clock/reset review elaborates the actual design into Yosys JSON, inventories
register clock/reset connections, and follows register-launch domains through
combinational logic to detect cross-domain receiving registers. A memory belongs
to the clocks that write it; its clocked ports count as registers, and contents
that are written with one clock and read with another are listed with the memory's
name, both clocks and the source line. Latches, unclocked memory writes and modules
without contents are listed as not read. It never automatically approves
synchronizers, reset release, handshakes, reconvergence or metastability behavior.
Even a single-clock report is labelled `review_required`, not qualified CDC signoff.
The checker identifies two-stage chains, bit by bit and with no first-stage fanout,
and matched asynchronous reset-release chains of two or more registers (shift registers and
active-high resets included) as candidates, not waivers. Each asynchronous reset is listed with
`ends`: `step`, or why it does not end in step with the clock of its register (`pin`, `gate`,
`clock`, `logic`, `unknown`).
Reports list required MTBF, physical recovery/removal, reset sequencing and protocol/coherency evidence.

Constraint assistance validates the configured `asic.clock` against elaborated
top-level input ports, then creates a **draft** SDC. Explicit `constraints.ioDelays`
and `uncertaintyNs` supply interface budgets; missing budgets remain findings.
An explicitly reviewed `asic.sdc` is copied into the native physical flow.
It does not silently alter
the ASIC configuration, invent I/O delays, or add false/multicycle paths.

Both settings are tables in **Project settings**, **Digital verification**: *Times outside the chip*
(`constraints.ioDelays`) and *Clock of each input* (`cdc.inputDomains`). The rows are the ports of the
top module, read from the source without a tool. An entry counts for a whole port: `din[*]` and the full
range `din[15:0]` typed in the window become `din`. One bit such as `din[3]` cannot have an entry of its own.
The clocks in the lists are the clock of the ASIC settings and every one-bit input that makes a register
work, in the top module or below it. This is a reading of the text: a clock input that goes only through a gate, or
only into a finished block without a source, is not found. Its name can be written with **Edit as text**.
The table of times is not used by a chip build until it is its timing file
([more](RTL_TO_GDS.md#timing-constraints)).

Timing exploration indexes real detailed native STA `.rpt` files from recorded
ASIC runs, shows startpoint/endpoint/slack, and opens the source report at the
path's line. Reports are marked stale when recorded input fingerprints differ.
It cannot create path evidence from summary slack alone. New ASIC runs also
expose detailed STA reports as artifacts. This is report navigation, not native
exact-route highlighting of the timing path. For current-input reports with a
final ODB, **Highlight reported path nets** resolves exactly the net names listed
in that selected STA report using OpenDB and highlights them in embedded OpenROAD.
Reported launch/capture clock nets are included. Missing objects abort the
highlight operation; there is no cone fallback or guessed mapping. This highlights
entire named nets, not only individual physical branches between timing pins.
The positive native test uses a real final Counter STA report and database; the
negative test rejects an absent net. **Native timing cone** separately opens that database and
displays the endpoint's fan-in cone using the installed nominal Liberty. This
does not replace the selected report's corner analysis. Pin mismatch is reported,
not guessed beyond an existing D pin on the endpoint instance. A native offscreen
smoke test exercises the real cone command; desktop appearance remains unverified.

Verilator simulation now always enables `--assert`. Native passing and failing
tests exercise a concurrent `assert property` in simulation. Supported syntax is
limited by the installed Verilator version; unsupported syntax must fail compile.
This is sampled simulation, not formal proof or full IEEE SVA support. The
installed Yosys has no full concurrent-SVA frontend. Even the commercially
licensed [Verific integration](https://symbiyosys.readthedocs.io/en/latest/verific.html)
documents a supported subset; no license was purchased or proprietary frontend
installed for this update.

The full-chip PVT run exposed a waveform-export parsing failure for extracted
bus nodes such as `xchip.ua[0].t0`. ngspice interpreted the bracketed name as an
expression. Export now quotes the node inside `v(...)`/`i(...)`; a native regression
test verifies the waveform file is produced. Already-running drivers retain the
old command and cannot be repaired by modifying the Python adapter. A failed run
without a saved raw waveform must be rerun; it is never reclassified as passing.

API: POST `/api/v1/engineering/digital` with `descriptorPath` and `mode` set to
`formal`, `equivalence`, `cdc` or `constraints`. POST
`/api/v1/engineering/timing-paths` with `descriptorPath` for the timing index.

Run `python scripts/check-digital-native.py` in the configured development
environment for actual native smoke tests. Set `NANOMUCK_NATIVE_TESTS=1`
when running `pytest tests/daemon/test_digital.py` to include real positive and
negative Yosys tests. A dedicated Linux CI job enables these native tests.
The local backend suite also exercises saved-run restoration and header changes.

Saved runs are restored when opening a project and selectable in the panel.
Orphaned running records have unknown outcomes, not automatic success. Source
fingerprints include recursive literal HDL includes, declared dependencies,
proof candidates/models and reviewed SDC. External tool/PDK installations are
not completely fingerprinted; changing them requires rerunning checks.

## Remaining engineering expansion

### Chosen default: open-source verification

NanoMuck does not require or silently install a paid verification engine.
The digital panel explains the supported checks in plain language. A completed
job is not automatically a passing result, and candidate synchronizers are not
qualified protection. Full IEEE SVA coverage and qualified CDC/reset signoff
remain outside the proven capabilities of this installation. Missing evidence
must remain visible rather than being converted to a green pass.

- Digital: complete SVA/SMT formal engines, broader sequential mapped-netlist coverage, qualified
  CDC/reset methodology, complete interface budgets and graphical timing-path
  cross-probing. The implemented first-level checks do not certify these.
- Analog: general noise, explicit loop-gain stability and offset workflows,
  reusable parameter/sizing exploration and comparative dashboards. Existing
  AC/DC/transient and characterization support must not be mistaken for these.
- Mixed-signal: general macro contracts, supply-domain/interface checks and
  reusable assembly verification rather than example-specific scripts.
- Physical: integrated floorplan/macro editing and navigable violation reports
  beyond native tool sessions.
- Reliability: geometry-mapped dynamic whole-chip EM/IR, approved aging and
  ESD/latch-up qualification, assembly/package assumptions and acceptance.

Foundry-qualified models and external acceptance cannot be replaced by invented
limits or a UI pass flag. Existing PVT runs continue independently of RTL lint.
This source update is not automatically installed in the desktop application.

Native tool reference: https://verilator.org/guide/latest/verilating.html

Yosys references:
https://yosyshq.readthedocs.io/projects/yosys/en/v0.64/cmd/index_passes_equiv.html
https://github.com/YosysHQ/yosys/blob/main/docs/source/using_yosys/more_scripting/model_checking.rst
