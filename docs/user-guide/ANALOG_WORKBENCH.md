# Analog workbench

The Analog view has a line **Analysis settings** above the editor. Open it, choose an
analysis, press **Save analysis settings**, and then **Run SPICE**. Settings are
stored in the portable project descriptor. The line says which circuit is simulated:
the drawing (`.sch`) if the project has one, else the circuit file. Xschem makes the
netlist of a drawing again for every run, so save changes in Xschem first. A run keeps
its ngspice driver and its numbers, and its output names the circuit that ran.

To simulate another circuit, open its file in the Explorer (`.sch`, `.cir`, `.sp` or `.spice`) and press **Use this circuit**
beside **Run SPICE**. **Run SPICE** then simulates this file, for a drawing with the sheets that it uses, until you choose another
one. Choose the time and the signals in **Analysis settings**. A new project with a schematic takes the symbols and transistor models of the **Chip process** that you choose in the
set-up window, if its process kit is installed.

A circuit file can use other files with `.include` or `.lib`. Write their path from the folder of the circuit file
(`.include ../reference/comparator.spice`) or from the project folder. If ngspice leaves a part out because its line has no
value, the run is red and names the part and its line. Numbers have a decimal point: `R1 in out 10,5k` does not start, because ngspice would
read it as another value. Write a title on the first line, for example `* RC filter`. In a project without a process ngspice leaves this line out, so a circuit file that begins with a part does not start.

When a run fails, the first words of the red box say why, with the line of your circuit file: a parameter that is not defined, a
command that ngspice does not know, a transistor of another process, a file that was not found, or a signal that the circuit does not
have (then with the signals that it has). A drawing has no lines: there the line is the one in `simulation.cir`, the copy that this run
gave to ngspice. Change the drawing, not this copy. A circuit file must not have its own `.control` part that ends with `quit`; NanoMuck adds its own.

## Learn frequency response with the RC example

1. Create a project from the sample **RC low-pass**.
2. Open **Analysis settings** and choose **AC frequency response**.
3. Use source `Vin`, start `1`, stop `100k`, 50 points per decade, signal `v(out)`.
4. Press **Save analysis settings**, then **Run SPICE**.
5. The magnitude plot opens automatically. Open `phase.csv` from the run
   artifacts for phase in degrees. The frequency axis is logarithmic.

The example's 1 kΩ resistor and 1 µF capacitor have a cutoff near 159.15 Hz.
The expected magnitude there is about 0.707 V for the 1 V AC input and phase
is about −45°. The live integration check verifies both quantities.
Magnitude is shown in V or A, not dB. The selected source is assigned AC
magnitude 1 only in the generated run deck. Other AC sources retain their
saved settings. AC analysis linearizes nonlinear devices around their DC bias;
set that bias appropriately in Xschem before interpreting an amplifier response.

## Learn DC transfer with the SKY130 Op-Amp

1. Create a project from the sample **SKY130 Op-Amp**.
2. Press **Open schematic in Xschem** beside the analysis settings to see the symbols of the installed process kit. Close Xschem.
3. Choose **DC transfer sweep**, source `VINP`, start `0.2`, stop `1.8`, step `0.02`.
4. Press **Save analysis settings**, then **Run SPICE**.
5. Set *PDK corner* to **Slow (ss)** and repeat, to see a slow process.

The amplifier copies its input. From 0.2 V to about 1.45 V the output differs from the input by
less than 20 mV. Above that it bends away: at 1.8 V it is about 0.26 V too low. The limits of this sample belong to the transient analysis, so this run
says *Not checked*. Set the analysis back afterwards, as the guide of the sample says. The
saved schematic is unchanged by the sweep. Only increasing sweeps are currently
supported, with at most 100,000 intervals. SPICE `m` means milli and `meg` means
million. Source names must be top-level independent voltage/current sources.

## Layout and verification

Projects with a layout have **Open layout in Magic** beside the analysis settings.
A limit (`checks`) belongs to one kind of analysis; a run of another kind prints *Not checked*
(see [Limits on curves](../characterization-and-signoff.md#limits-on-curves)). Use the Layout view for
**DRC + Extract + LVS**, followed by capacitance-only or RC transient analysis.
The samples **SKY130 Op-Amp**, **PWM to Analog Lab**, **Sine DAC Lab** and both process node labs
have such a layout.
Verification and characterization are separate runs; changing a schematic or
layout requires rerunning the relevant checks.

## Current scope

The workbench supports single-run transient, DC and AC analysis with real ngspice,
native Xschem/Magic access and selectable process corners. In the separate
**Characterization & signoff** workspace, configured projects can run CACE and seeded
Monte Carlo. **Cross-probe** connects exact named signals to supported source/native
views. These are no longer merely installed executables: adapters and project settings
exist, but each action needs its own configured inputs and inspection of real results.
See [characterization and variation](../characterization-and-signoff.md).

Single-run analysis is not an automatic PVT matrix. Dedicated noise, loop-gain/stability,
offset, automated sizing and general analog place-and-route workflows are not exposed
here. AC magnitude/phase alone do not establish an amplifier's stability.
The PWM mixed-signal bridge is a specific one-way recorded waveform-to-SPICE handoff,
not a general bidirectional analog/digital co-simulator. Generic source-to-extracted-net
name reconciliation and target-qualified full-chip signoff remain limitations.
No example is certified tapeout-ready.

The reproducible WSL check is `python scripts/verify-analog-characterization.py`.
It creates isolated example projects under `work/` and checks actual RC AC and
SKY130 DC numerical results.
