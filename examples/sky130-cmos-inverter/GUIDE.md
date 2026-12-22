# SKY130 CMOS Inverter — guided lab

**Path:** Analog · Intermediate. **Goal:** Simulate a real SKY130 transistor schematic.

## Before you start

- A connected NanoMuck daemon; a local editable project copy; save files before running.
- ngspice for analog simulation; native Xschem only when opening a schematic.

Start with simulation or inspection. Physical builds can take substantial time and memory;
this guide does not start them automatically. Save/stop native sessions deliberately.

## File map

- [schematic/sky130_cmos_inverter.sch](schematic/sky130_cmos_inverter.sch) — configured design or verification input.
- [README.md](README.md) — original project notes and additional specialist material.
- Your renamed project file — portable settings, paths and workflow configuration.

## Step-by-step workflow

1. Create this example in File → Examples, give your copy a meaningful name and choose a short local path. Open this GUIDE.md from Explorer; read the existing README for specialist details.
2. Inspect the file map above and Project build settings. Confirm the configured top/bench, models, units and input paths before launching tools.
3. Run SPICE using the configured schematic/netlist. Open the analog waveform and compare v(in), v(out). Review the analysis step/stop settings; initial voltages are not final results.
4. Open Results library and Run review to select the exact readable run name/date. Inspect reports, metrics, warnings and outputs at every relevant step. Use Improve design / Problems to distinguish current findings from historical failures.
5. Save source and settings edits, change one variable at a time, rerun the affected checks and compare against the baseline. Old results may remain visible but become stale. Reopen saved outputs without launching another build.

## Expected observations

Open the configured schematic in native Xschem, run SPICE and compare v(in)/v(out) during the transient. Inspect supply, device symbols and generated netlist before editing.

These are observations to verify, not a claim that a physical run was performed for this
copy. Read actual tool evidence, corner conditions and coverage before accepting a result.

## Parameters and safe experiments

- Analog analysis: transient, step 10p, stop 8n; PDK sky130A, corner tt.

**Try:** Increase output loading in a copied bench and measure delay rather than just polarity.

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

**Specific limitation:** This template is schematic-first, with no configured physical layout flow. The models must be SKY130A, not generic MOS approximations.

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
