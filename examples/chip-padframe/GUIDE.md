# Counter Chip Lab — guided lab

**Path:** Physical · Advanced. **Goal:** Learn the difference between a digital core and a pad-integrated chip.

## Before you start

- A connected NanoMuck daemon; a local editable project copy; save files before running.
- Verilator for RTL simulation; Yosys for supported elaboration/verification actions. Formal/equivalence need their configured engines and models; inspect coverage limits.
- Physical flow: librelane, PDK sky130A, library sky130_fd_sc_hd. Install/verify those exact dependencies in Runtime setup; a different PDK is not interchangeable.

Start with simulation or inspection. Physical builds can take substantial time and memory;
this guide does not start them automatically. Save/stop native sessions deliberately.

## File map

- [src/counter.sv](src/counter.sv) — configured design or verification input.
- [tb/counter_tb.sv](tb/counter_tb.sv) — configured design or verification input.
- [README.md](README.md) — original project notes and additional specialist material.
- Your renamed project file — portable settings, paths and workflow configuration.

## Step-by-step workflow

1. Create this example in File → Examples, give your copy a meaningful name and choose a short local path. Open this GUIDE.md from Explorer; read the existing README for specialist details.
2. Inspect the file map above and Project build settings. Confirm the configured top/bench, models, units and input paths before launching tools.
3. Search (Ctrl+Shift+P) for **Simulate RTL**, or press F5. Open the waveform artifact inside the IDE; use the expected observations below and read the testbench assertions/log. A waveform alone is not proof of correctness.
4. Review the 20 ns clock and real I/O/reset assumptions. Use Chip & pads to inspect the wrapper, pin mapping and supplies, then Build chip. Do not loosen constraints or auto-waive findings to manufacture a clean result.
5. Open Results library and Run review to select the exact readable run name/date. Inspect reports, metrics, warnings and outputs at every relevant step. Use Improve design / Problems to distinguish current findings from historical failures.
6. Save source and settings edits, change one variable at a time, rerun the affected checks and compare against the baseline. Old results may remain visible but become stale. Reopen saved outputs without launching another build.

## Expected observations

Simulate the counter, inspect Chip & pads pin mapping and supplies, then build chip. Inspect pad orientation, power-up assumptions, fill/seal-ring evidence, DRC scope and LVS.

These are observations to verify, not a claim that a physical run was performed for this
copy. Read actual tool evidence, corner conditions and coverage before accepting a result.

## Parameters and safe experiments

- RTL top: counter; simulation top: counter_tb; trace: true.
- Clock: clk, 20 ns. Floorplan sizing is not fixed by asic.dieArea; inspect the flow/target defaults.

**Try:** Trace one counter bit through the generated wrapper to its output pad.

Predict the change first; modify your project copy, not the bundled template. Retain the
baseline bench and outputs and review input/settings freshness before comparisons.

## Troubleshooting

- **Disconnected / failed to fetch:** inspect Connection & runtime identity and Runtime
  setup. Refresh run status before retrying a run request; it may already have started.
- **Missing tool or PDK:** install/verify the configured dependency. Do not replace a
  foundry model or cell library with a drawing or unrelated technology.
- **Simulation failed:** open the exact saved run; inspect its assertion/error and source
  location. Keep the failing case and correct the implementation or mistaken test contract.
- **Empty waveforms:** check tracing or requested analog signals, inspect simulation
  completion and open the actual artifact in Results. Initial-solution text is not a plot.
- **Build warning/violation:** inspect the originating run and step in Problems/Run review,
  navigate to the report/native view and correct the design. Rebuild affected stages only
  when appropriate; hidden/waived findings are not repaired findings.
- **Old results:** select the readable run name/date in Results; do not restart a long build
  just to reopen a netlist, waveform, ODB or GDS. Stale evidence is not current signoff.

**Specific limitation:** Some counter bits intentionally have no output pad. Historical accepted results in README are version-specific and do not accept your new run; read every current warning.

## Completion checklist and limits

- [ ] Configured sources, tool/model versions and analysis/clock assumptions reviewed.
- [ ] Expected observations checked against actual outputs, not just process completion.
- [ ] Relevant warnings, failures and coverage gaps inspected and documented.
- [ ] Source/settings saved; baseline and new run can be reopened and distinguished.
- [ ] Any physical/target checks reviewed separately from functional simulation.

This is a learning example, **not tapeout-ready certification**. A real fabricated device
requires a selected target/process, full applicable verification and electrical/power/
reliability review, packaging/bring-up assumptions and external submission/lab acceptance.
Unavailable checks remain unavailable; no certification is implied by exporting a GDS.
