# Analog workbench

The Analog view has a line **Analysis settings** above the editor. Open it, choose an
analysis, press **Save analysis settings**, and then **Run SPICE**. Settings are
stored in the portable project descriptor. The line says which circuit is simulated:
the drawing (`.sch`) if the project has one, else the circuit file. Xschem makes the
netlist of a drawing again for every run, so save changes in Xschem first. A run keeps
its ngspice driver and its numbers, and its output names the circuit that ran.

In an empty project, press **+** in the Explorer and add an Xschem schematic or a SPICE netlist. The first circuit of a project is
the one that is simulated, for 30 ms and with the signals `v(in)` and `v(out)`; change both in **Analysis settings**. A circuit needs a
ground, the point that is 0 V. Without one the run does not start: press **GND** above the drawing and connect it, or call the node `0` in
a circuit file.

To simulate another circuit, open its file in the Explorer (`.sch`, `.cir`, `.sp` or `.spice`) and press **Use this circuit**
beside **Run SPICE**. **Run SPICE** then simulates this file, for a drawing with the sheets that it uses, until you choose another
one. When a drawing with parts is open and the project simulates another circuit, **Run SPICE** asks once which of the two you mean and keeps
your answer. Choose the time and the signals in **Analysis settings**. A new project gets a small example netlist and an empty drawing. **Run SPICE** simulates the
netlist (its name ends in `_rc.cir`) until you choose the drawing. A new project with a schematic takes the symbols and transistor models of the **Chip process** that you choose in the
set-up window, if its process kit is installed.

A circuit file can use other files with `.include` or `.lib`. Write their path from the folder of the circuit file
(`.include ../reference/comparator.spice`) or from the project folder. If ngspice leaves a part out because its line has no
value, the run is red and names the part and its line. Numbers have a decimal point: `R1 in out 10,5k` does not start, because ngspice would
read it as another value. Write a title on the first line, for example `* RC filter`. In a project without a process ngspice leaves this line out, so a circuit file that begins with a part does not start.

The times in **Analysis settings** have to fit the sources of the circuit. Three cases are red, and each one says which times fit:

- More than about a million periods, for example a clock of 10 ns from 0 to 30 ms. The run does not start: it could take hours. If you
  really want all of them, give the period as a parameter: `.param t=10n`, and `{t}` in the source. Then the run starts, and **Stop** ends it.
- A `PULSE` with a rise or fall time of 0 that is shorter than the step. ngspice takes the step for the 0, so it would simulate another pulse.
- A `SIN` for which ngspice took fewer than two points in a period. The curve is kept for a look, but it is wrong: it can be a flat line.

When a run fails, the first words of the red box say why, with the line of your circuit file: a parameter that is not defined, a
command that ngspice does not know, a transistor of another process, a file that was not found, or a signal that the circuit does not
have (then with the signals that it has). A drawing has no lines: there the line is the one in `simulation.cir`, the copy that this run
gave to ngspice. Change the drawing, not this copy. When one wire of a drawing has two labels, the red box says both names: remove one label. When Xschem does not find a symbol of the drawing, its part would be missing in the circuit. The run stops then and names the symbol: put the symbol file into the project folder, or take another part. A circuit file must not have its own `.control` part that ends with `quit`; NanoMuck adds its own.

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
The plot shows it in dB: 0.707 V is -3 dB. `waveforms.csv` and a limit hold the plain size, 0.707. The selected source is assigned AC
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

### Make a layout ready for a chip

A chip needs three files of a block: its layout (GDS), its outline with the pins (LEF) and a Verilog file that names
the pins and has nothing inside.

1. In Magic, make every pin of the drawing a port. You can also say what a pin does: put the box around its label and type
   `port class input` (or `output`, `inout`) in Magic's console, and for the supply pins `port use power` or `port use ground`.
2. Press **DRC + Extract + LVS**.
3. When the check has passed, press **Make block files (GDS, LEF, Verilog)** below its result. The files go into the folder
   `layout`, with the name of the cell. A file that is there already is replaced only after your yes. The Verilog file
   stays as you corrected it while the pins are the same and what the drawing says about them stands in it.
4. Read the sentence under the button. When the drawing does not say what a pin does, NanoMuck takes a pin for an input
   when the outline shows gates on it and no output of a transistor (it does not show resistors), every other one for an inout,
   and knows supply pins by names like `vdd` and `VSS`.

NanoMuck itself places own blocks only in a chip for wafer.space (GF180MCU): add the files to the project of the chip, open
**wafer.space target** and press **Add own block**.

Magic's form for the 1k resistor of GF180MCU (`ppolyf_u_1k`) always draws a guard ring and has no switch for it. The form
belongs to the process kit. For a resistor without the ring, type this in Magic's console, with your own name, width and
length: `magic::gencell gf180mcu::ppolyf_u_1k_6p0 R1 w 1 l 10 nx 1 guard 0`.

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
