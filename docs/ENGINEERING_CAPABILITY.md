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
the configured 1–100 logical steps in default bounded mode. An assertion in a
clocked block is judged one step after its clock edge, so the solver gets one step
more than configured. Explicit `mode:
"induction"` requests temporal induction, which covers every step from the first
one on; only a successful native induction result establishes that proof. `multiclock: true` uses Yosys clock-to-logic
conversion, not physical clock timing analysis. The report records the mode,
bound and assumptions; counterexamples and native
logs remain accessible even when a job fails. A failure names the broken assertion with
its file and line, or says that the tool stopped, that the time was over or that the
assumptions exclude every case. The counterexample lists the signals of the design first;
`tool_internal` holds what Yosys made, and `counterexample.raw.vcd` in the run folder is
the file as Yosys wrote it. Unsupported SAT cells fail rather
than being ignored. This is not a complete SVA/SymbiYosys workflow.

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
combinational logic to detect cross-domain receiving registers. Unknown cells
are listed. It never automatically approves synchronizers, reset release,
handshakes, reconvergence or metastability behavior. Even a single-clock report
is labelled `review_required`, not qualified CDC signoff. The checker identifies
single-bit two-stage chains with no first-stage fanout and matched asynchronous
reset-release chains as candidates, not waivers. Reports list required MTBF,
physical recovery/removal, reset sequencing and protocol/coherency evidence.

Constraint assistance validates the configured `asic.clock` against elaborated
top-level input ports, then creates a **draft** SDC. Explicit `constraints.ioDelays`
and `uncertaintyNs` supply interface budgets; missing budgets remain findings.
An explicitly reviewed `asic.sdc` is copied into the native physical flow.
It does not silently alter
the ASIC configuration, invent I/O delays, or add false/multicycle paths.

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
