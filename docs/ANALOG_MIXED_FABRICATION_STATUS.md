# Analog, mixed-signal and fabrication: repository review

Reviewed 12 October 2026. This describes source capabilities, not a new installed
release, a completed production run or manufacturing acceptance.

Names and states brought up to date on 19 December 2026 (0.5.0-rc.3):

- The samples for circuits are now RC low-pass, SKY130 Op-Amp, PWM to Analog Lab and Sine DAC Lab. The
  examples `sky130-cmos-inverter`, `sky130-inverter` and `pwm-analog-chip` named below are in the
  source and are no longer offered for new projects.
- Limits on curves, the statistics and corners of GF180MCU and the two IHP processes, and layout checks on
  all four processes were added. What was run on each one is in [PDKS.md](PDKS.md#evidence).
- The way from a digital run to SPICE takes several signals and a level that the circuit file
  states (`AUTO SIGNALS`). It is still one-way.
- The samples for films, MEMS and nano are the Thin-film Resistor Lab, Optical Filter Lab, Pressure Sensor
  Lab and Nanowire Sensor Lab, with the [MNT workbench](mnt/README.md).

## Analog: real tool workflows, incomplete general design coverage

Important files:

- `app/src/components/AnalogWorkbench.tsx`: transient/DC/AC controls and native access.
- `daemon/nanomuckd/adapters/ngspice.py`: saved netlist/schematic handling, analysis
  decks and numerical waveforms/AC phase outputs.
- `daemon/nanomuckd/adapters/cace.py`: configured native characterization.
- `daemon/nanomuckd/adapters/monte_carlo.py`: seeded component tolerances and supported
  SKY130 variation, sample records and measurement summaries.
- `daemon/nanomuckd/adapters/layout.py` and `postlayout.py`: Magic/Netgen verification
  and extracted simulation paths.
- `app/src/components/CharacterizationPanel.tsx` and `CrossProbePanel.tsx`: docked checks,
  prerequisite guidance and supported named-net probing.

The RC, CMOS inverter and SKY130 OTA examples supply distinct learning workflows.
CACE and Monte Carlo require their explicit descriptor sections, benches and measurements.
Monte Carlo rejects non-self-contained benches; a native PDK declaration is required
for supported SKY130 process/mismatch variation. Sample pass fraction is not guaranteed
manufacturing yield. Exact-name probing does not solve arbitrary renamed/flattened nets.

Still missing as general guided workflows: dedicated noise analysis, loop-gain/stability,
offset characterization, automated sizing exploration, broad PDK/device coverage,
general analog place-and-route and target-qualified full-chip signoff.
The older analog guide's statement that CACE/Monte Carlo/probing were absent was stale;
it has been corrected to distinguish implemented workflows from their limits.

## Mixed-signal: a specific handoff, not general co-simulation

Important files: `daemon/nanomuckd/mixed_bridge.py`, its endpoint in `app.py`,
`tests/daemon/test_mixed_bridge.py`, and `examples/pwm-analog-chip/`.
The PWM example contains digital RTL/testbench, analog RC/OTA bench, OTA layout/reference,
and post-layout bench. Its bridge turns recorded one-bit `pwm_out` transitions into a
SPICE PWL stimulus inside the explicit AUTO PWM block. It is one-way and uses a fixed
1.8 V high level; it is not a reusable supply-domain/interface contract for arbitrary chips.

Do not infer that separately succeeding digital and analog runs establish a whole-chip
assembly pass. Broad mixed-language co-simulation, interface voltage/threshold validation,
level shifting, model/port reconciliation, general macro assembly and whole-chip qualified
verification remain engineering gaps. Follow each example's actual guide and retain its
artifacts and caveats.

## Fabrication: real exploratory thin-film geometry

Important files: `microfabrication.py`, `microfabrication_device.py`,
`microfabrication_coupon.py` and `microfabrication_coupon_project.py` under the daemon;
`MicrofabricationPanel.tsx`, `MicrofabricationDesigner.tsx` and `CouponDesigner.tsx` in the UI;
the process profile schema; and [microfabrication](MICROFABRICATION.md) /
[coupon instructions](THIN_FILM_COUPONS.md).

Implemented: versioned process provenance, unknown/assumed/confirmed values, editable
serpentine resistor/pads, hierarchical resistor coupon arrays, actual KLayout-generated
GDS, implemented width/gap checks with locations, measurement maps, fingerprints,
saved review runs and Results reopening. No CMOS PDK is substituted for a lab process.

Not implemented/qualified: a university-approved recipe, comprehensive process rule deck,
mask-writer transformations and exposure polarity, equipment control, FEM/MEMS process
simulation or fabrication authorization. Only specific implemented rules execute. Export
can succeed with failed geometry checks and keeps them in the review evidence.
`fabricationApproved` remains false. Lab requirements, training and supervision are external.

## NAND learning: an IDE tutorial, not a fabricated Hack computer

Local single-bit NAND-derived gate lessons have editable HDL, actual evaluation,
truth tables, predictions, wire inspection, hints and export/import. The 12-project
roadmap links to the official course tools for capabilities absent from the local engine.
The authors' [course overview](https://www.nand2tetris.org/course) and
[software page](https://www.nand2tetris.org/software) define that full course scope.

**Learn the IDE** has 18 short lessons that are done in the window itself
([the lessons](user-guide/LEARNING.md#the-lessons)). It teaches separate real Counter/Tiny8 projects,
tool setup, settings, hierarchy, saved outputs, findings, analog/mixed extensions and
thin-film review. Each local lab links to its corresponding official project reference.
No complete course solutions or materials are republished; observe the authors'
[usage terms and request about solutions](https://www.nand2tetris.org/license).

The local teaching `.hdl` is not converted into synthesizable SystemVerilog. The official
Hack course, NanoMuck's digital examples and thin-film geometry are separate tracks.
Opening a panel does not mark an engineering check completed.

## This pass: what was changed and verified

A broad read-only audit was not completed. A narrower one of four files gave two
findings. They were verified in the code and led to basic analog form guards
(empty signals/fields and invalid AC points), signal whitespace normalization and
preservation of a selected source through analysis-type changes. The PWM bridge now
rejects ambiguous scalar signals, unknown/high-impedance values and invalid/backwards
timestamps; it also accepts standard millisecond/second VCD units.

Still unresolved: the bridge does not expose recorded trace duration or validate it
against the analog stop time. A PWL source holds its last value beyond the recording;
do not interpret that extrapolated segment as additional verified digital behavior.
Merely appending an endpoint would not make simulation beyond the recording valid.
The fixed supply and one-way behavior remain explicit limits. General firmware,
co-simulation, fabricating a Hack CPU and lab qualification were not added.

Verified in this pass: 169 frontend tests, 56 selected analog/layout/mixed/fabrication
backend tests (one environment-dependent skip), all 28 browser workflow checks,
changed Python lint and production
TypeScript/Vite build pass. These backend tests do not constitute a fresh native PVT,
CACE, manufacturing or qualification run. One initial full frontend run timed out on
an unrelated dynamic-import test; the subsequent full run passed unchanged.
No installer/service restart, user project mutation or long physical run was performed.
The update is source-only and not installed.

Primary tool references: [ngspice documentation](https://ngspice.sourceforge.io/docs.html),
[KLayout geometry/DRC](https://www.klayout.de/doc-qt5/manual/drc_basic.html),
[Verilator overview](https://verilator.org/guide/latest/overview.html) and
[Yosys introduction](https://yosyshq.readthedocs.io/projects/yosys/en/latest/introduction.html).
