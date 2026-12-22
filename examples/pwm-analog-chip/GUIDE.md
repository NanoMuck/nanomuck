# PWM Analog Chip Lab — guided lab

**Path:** Mixed-signal · Advanced. **Goal:** Connect the concepts of a digital PWM, RC smoothing and an analog buffer.

## Before you start

- A connected SiliconBench daemon; a local editable project copy; save files before running.
- Verilator for RTL simulation; Yosys for supported elaboration/verification actions. Formal/equivalence need their configured engines and models; inspect coverage limits.
- ngspice for analog simulation; native Xschem only when opening a schematic.
- Magic, Netgen and KLayout, plus the configured sky130A model/technology files, for layout verification/extraction.
- Physical flow: librelane, PDK sky130A, library sky130_fd_sc_hd. Install/verify those exact dependencies in Runtime setup; a different PDK is not interchangeable.

Start with simulation or inspection. Physical builds can take substantial time and memory;
this guide does not start them automatically. Save/stop native sessions deliberately.

## File map

- [src/pwm4.sv](src/pwm4.sv) — configured design or verification input.
- [tb/pwm4_tb.sv](tb/pwm4_tb.sv) — configured design or verification input.
- [analog/pwm_rc_ota.cir](analog/pwm_rc_ota.cir) — configured design or verification input.
- [layout/sky130_ota.mag](layout/sky130_ota.mag) — configured design or verification input.
- [reference/sky130_ota.spice](reference/sky130_ota.spice) — configured design or verification input.
- [tb/postlayout_pwm.cir](tb/postlayout_pwm.cir) — configured design or verification input.
- [README.md](README.md) — original project notes and additional specialist material.
- Your renamed project file — portable settings, paths and workflow configuration.

## Step-by-step workflow

1. Create this example in File → Examples, give your copy a meaningful name and choose a short local path. Open this GUIDE.md from Explorer; read the existing README for specialist details.
2. Inspect the file map above and Project build settings. Confirm the configured top/bench, models, units and input paths before launching tools.
3. In the RTL view, search (Ctrl+Shift+P) for **Simulate RTL**, or press F5. Open the waveform artifact inside the IDE; use the expected observations below and read the testbench assertions/log. A waveform alone is not proof of correctness.
4. Run SPICE using the configured netlist. Open the analog waveform and compare v(PWM), v(FILTER), v(VOUT). Review the analysis step/stop settings; initial voltages are not final results.
5. Open layout/sky130_ota.mag in the configured native layout tool. Run DRC + LVS, inspect actual rule findings and netlist comparison, then run the configured post-layout transient (and RC transient where supported). Keep schematic, extracted netlist and reference cell names consistent.
6. Review the 10 ns clock and real I/O/reset assumptions. Use Build ASIC for the configured physical flow. Do not loosen constraints or auto-waive findings to manufacture a clean result.
7. Open Results library and Run review to select the exact readable run name/date. Inspect reports, metrics, warnings and outputs at every relevant step. Use Improve design / Problems to distinguish current findings from historical failures.
8. Save source and settings edits, change one variable at a time, rerun the affected checks and compare against the baseline. Old results may remain visible but become stale. Reopen saved outputs without launching another build.

## Expected observations

Simulate PWM RTL, run the PWM/RC/OTA SPICE bench and inspect v(PWM), v(FILTER), v(VOUT). Run OTA layout checks and post-layout bench. For assembled-chip experiments read layout/combined/README.md separately.

These are observations to verify, not a claim that a physical run was performed for this
copy. Read actual tool evidence, corner conditions and coverage before accepting a result.

## Parameters and safe experiments

- RTL top: pwm4; simulation top: pwm4_tb; trace: true.
- Clock: clk, 10 ns. Die coordinates (µm): [0,0,100,100].
- Analog analysis: transient, step 1n, stop 2.56u; PDK sky130A, corner tt.
- Post-layout analysis: step 1n, stop 2.56u; corner tt.

**Try:** Change duty, predict average filter voltage, compare actual simulated ripple and review the assembled-layout documentation before any chip-level claim.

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

**Specific limitation:** The default ASIC build is the pwm4 digital block; default layout checks target the OTA. Neither button automatically proves the combined chip. Do not confuse an independently generated SPICE stimulus with live RTL/SPICE co-simulation.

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
