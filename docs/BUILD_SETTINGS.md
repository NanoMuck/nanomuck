# Build settings inside NanoMuck

Open a project, save source edits, then search
(Ctrl+Shift+P) for **Project settings**.
The panel uses the daemon's versioned project schema, so exposed fields match
the installed backend. Changes are staged until **Validate & apply**. Reload
discards pending edits. Invalid configurations and stale dialogs cannot overwrite
the descriptor. Save/stop native sessions and finish active project runs first.

The parts that your project has stand first. All others are under **Add another part**.
Each setting has a plain name. The small name beside it is the one in the project file.
A setting that starts with **Set** may be missing: without its tick the default counts.

## Digital

- RTL inputs: ordered sources/testbenches, include directories, defines and data dependencies.
- Simulation: testbench top and tracing.
- Verification: formal depth/mode, equivalence inputs/cell models, CDC annotations,
  uncertainty and I/O budgets. Coverage limitations still apply.
- ASIC: clock period (ns), port, PDK/library, project-relative SDC, optional die
  rectangle (µm), core utilization (%), placement density (%) and ABC strategy.

Unset overrides preserve LibreLane/PDK defaults. Core utilization affects automatic
floorplan sizing; fixed die sizing remains authoritative when enabled. Placement
density is a percentage (55, not 0.55). SDC files hold detailed timing constraints;
the clock-period field is not an SDC editor. Use **Build ASIC**, inspect the
generated config, timing reports and native OpenROAD/KLayout results. Flow completion
and GDS generation are not proof of timing closure or tapeout acceptance.

## Analog and layout

Select transient/DC/AC, source, step/start/stop or AC point count, measurement
signals and model corner. Engineering suffixes such as `1n` and `10u` are SPICE
units. Changing analysis type may require enabling its additional fields; validation
explains missing settings. Device dimensions, supplies, solver options and physical
geometry remain editable in the native schematic/netlist/Magic source, not a second
PDK implementation.

Layout settings expose source/cell/LVS reference, post-layout bench, corner,
analysis duration/signals and resistance threshold (mΩ). Re-run DRC/extraction/LVS
after native edits; then run C or RC transient using the Layout Lab controls.
Characterization exposes the CACE datasheet/source/parameter selection and Monte
Carlo sample count, seed, variation/distributions and measurement bounds.
Limits on curves, Monte Carlo measurements and varying parts have rows of fields, with
the same values as text below them.
Lists have one entry per line; other dictionaries, tuples and structured collections
use JSON editors. They are validated by the same project schema on apply.

## Mixed signal and evidence

A mixed-signal project combines digital, analog and layout sections. Configure
each supported section separately, simulate digital, generate the example's PWM
bridge, run analog and extracted-layout analysis, characterize, then inspect target
checks. This is not a general automatic mixed-signal assembly wizard. Target checks
are explicit actions: saving settings never executes configured signoff commands.
Previous outputs remain visible as history; rerun affected stages. Missing foundry
qualification data and shuttle acceptance cannot be created by configuration.

The panel exposes supported project controls, not every option of every upstream
tool. Native configuration/datasheet files remain the advanced escape hatch.
LibreLane override reference: https://librelane.readthedocs.io/en/latest/reference/step_config_vars.html

## Comparing settings

To compare several values of these settings without editing the project between
runs, search (Ctrl+Shift+P) for **Build experiments** (see [EXPERIMENTS.md](EXPERIMENTS.md)).
A reviewed candidate can be promoted back here with stale-state checking.
