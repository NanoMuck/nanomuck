# SKY130 Inverter Layout — guided lab

**Path:** Analog layout · Intermediate. **Goal:** Inspect an existing SKY130 cell, extract parasitics and compare simulation.

## Before you start

- A connected NanoMuck daemon; a local editable project copy; save files before running.
- ngspice for analog simulation; native Xschem only when opening a schematic.
- Magic, Netgen and KLayout, plus the configured sky130A model/technology files, for layout verification/extraction.

Start with simulation or inspection. Physical builds can take substantial time and memory;
this guide does not start them automatically. Save/stop native sessions deliberately.

## File map

- [layout/sky130_inv.mag](layout/sky130_inv.mag) — configured design or verification input.
- [tb/inverter.cir](tb/inverter.cir) — configured design or verification input.
- [README.md](README.md) — original project notes and additional specialist material.
- Your renamed project file — portable settings, paths and workflow configuration.

## Step-by-step workflow

1. Create this example in File → Examples, give your copy a meaningful name and choose a short local path. Open this GUIDE.md from Explorer; read the existing README for specialist details.
2. Inspect the file map above and Project build settings. Confirm the configured top/bench, models, units and input paths before launching tools.
3. Open layout/sky130_inv.mag in the configured native layout tool. Run DRC + LVS, inspect actual rule findings and netlist comparison, then run the configured post-layout transient (and RC transient where supported). Keep schematic, extracted netlist and reference cell names consistent.
4. Open Results library and Run review to select the exact readable run name/date. Inspect reports, metrics, warnings and outputs at every relevant step. Use Improve design / Problems to distinguish current findings from historical failures.
5. Save source and settings edits, change one variable at a time, rerun the affected checks and compare against the baseline. Old results may remain visible but become stale. Reopen saved outputs without launching another build.

## Expected observations

Open layout/sky130_inv.mag in native Magic; run DRC + LVS against sky130_fd_sc_hd__inv_1. Compare C transient and RC transient and inspect v(A), v(Y) in saved outputs.

These are observations to verify, not a claim that a physical run was performed for this
copy. Read actual tool evidence, corner conditions and coverage before accepting a result.

## Parameters and safe experiments

- Post-layout analysis: step 2p, stop 12n; corner tt.

**Try:** Compare C-only and RC waveforms using the same input bench and record delay changes.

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

**Specific limitation:** The zero milliohm threshold retains extraction detail; changing extraction settings requires a new run. A mismatch or extraction failure must not be waived as a pass.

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
