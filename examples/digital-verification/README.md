# Digital Verification Lab

Start with [GUIDE.md](GUIDE.md) for prerequisites, the file map, step-by-step workflow,
expected observations, safe experiments, troubleshooting and completion limits.

Open `digital-verification.sbproj`, then Characterization & signoff.

Basic level · combinational gates and proof. First select Simulate: the included
testbench checks all eight possible input combinations and opens an adder waveform.
This is a clockless core, not a complete chip; use Counter or Registered Mux for
the native RTL-to-GDS workflow.

1. Run RTL lint. The gate-level design should be clean.
2. Run formal checks. The explicit harness checks the adder arithmetic
   assertion with unconstrained inputs and no assumptions. The general runner
   reports its eight-step bound; this example is combinational.
3. Run Reference equivalence. Yosys compares the gate RTL with an independent
   behavioral specification. This is not technology-mapped-netlist equivalence.
4. Change the carry expression and rerun: incorrect logic must fail both checks.
   Restore your edit afterward. Formal failure can produce a VCD counterexample.
5. Clock/reset review has no registers here. Use Tiny8 for sequential inventory.
6. Draft constraints reports no clock for this combinational example. Use Tiny8
   for a clock draft; supply real I/O delay budgets before physical implementation.
7. Explore timing paths after an ASIC build of Tiny8. Each entry opens the native
   detailed report at its startpoint, including the actual cell-by-cell path.

This is a verification example, not a complete ASIC implementation or signoff.
