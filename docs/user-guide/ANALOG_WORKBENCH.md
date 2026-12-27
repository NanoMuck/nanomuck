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
your answer. It does not ask when the simulated sheet has this drawing in it, such as a test sheet with your circuit as a part. Choose the time and the signals in **Analysis settings**. A new project gets a small example netlist and an empty drawing. **Run SPICE** simulates the
netlist (its name ends in `_rc.cir`) until you choose the drawing. A new project with a schematic takes the symbols and transistor models of the **Chip process** that you choose in the
set-up window, if its process kit is installed.

A circuit file can use other files with `.include` or `.lib`. Write their path from the folder of the circuit file
(`.include ../reference/comparator.spice`) or from the project folder. If ngspice leaves a part out because its line has no
value, the run is red and names the part and its line. Numbers have a decimal point: `R1 in out 10,5k` does not start, because ngspice would
read it as another value. Write a title on the first line, for example `* RC filter`. In a project without a process ngspice leaves this line out, so a circuit file that begins with a part does not start.

**Temperature** in **Analysis settings** is how warm the circuit is, from -100 to 250 °C. Empty means the temperature that the circuit file sets
with `.temp`, or 27 °C. **Run SPICE** and Monte Carlo use it. When the circuit file sets another one, the run does not start and says so: keep one of
the two. The [test in every corner](#test-the-circuit-hot-cold-slow-and-fast) has temperatures of its own. The simulations after the layout and CACE do not use this field: for them write `.temp` into the test circuit, or the temperature into the data sheet.

The times in **Analysis settings** have to fit the sources of the circuit. Three cases are red, and each one says which times fit:

- More than about a million periods, for example a clock of 10 ns from 0 to 30 ms. The run does not start: it could take hours. If you
  really want all of them, give the period as a parameter: `.param t=10n`, and `{t}` in the source. Then the run starts, and **Stop** ends it.
- A `PULSE` with a rise or fall time of 0 that is shorter than the step. ngspice takes the step for the 0, so it would simulate another pulse.
- A `SIN` for which ngspice took fewer than two points in a period. The curve is kept for a look, but it is wrong: it can be a flat line.

A wire that hangs in the air has no voltage: only capacitors or gates are at it. When ngspice finds no solution because of it, the red box names the
node and the parts at it. Connect it, or put a resistor of `1G` from it to `0`. When ngspice does not know the model of a transistor, for example in
`M1 out in vdd vdd pmos`, the red box says how the line looks in the process of the project, with an `X` in front:
`XM1 out in vdd vdd sky130_fd_pr__pfet_01v8 w=1 l=0.15`. You can copy it.

Often ngspice finds some voltage for such a wire all the same, and the run goes on to its end. Then **Run output** has a line that begins with *Hint*
and names the node and the parts at it: its curve, and what depends on it, can be wrong. Connect it. If it is open on purpose, put the resistor of
`1G` there. The hint comes once for a run, for three nodes at most. Monte Carlo and the simulations after the layout do not give it.

A transistor for a high voltage at a low one, for example one for 5 V in a circuit with 1.8 V, is no mistake for ngspice: the run goes on. It switches on
late or not at all, so **Run output** has a line that begins with *Hint* and names the transistor for this voltage. Take that one only if no point of the
circuit goes higher than the supply. With a coil, a current source or a controlled source in the circuit there is no hint, because they can make a higher voltage.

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

In the corners `sf` and `fs` one kind of transistor is fast and the other one slow. Which one is different in each process kit, so read it in the menu
([the kits compared](../PDKS.md#using-a-node)).

The amplifier copies its input. From 0.2 V to about 1.45 V the output differs from the input by
less than 20 mV. Above that it bends away: at 1.8 V it is about 0.26 V too low. The limits of this sample belong to the transient analysis, so this run
says *Not checked*. Set the analysis back afterwards, as the guide of the sample says. The
saved schematic is unchanged by the sweep. Only increasing sweeps are currently
supported, with at most 100,000 intervals. SPICE `m` means milli and `meg` means
million. Source names must be top-level independent voltage/current sources.

## The frequency of a curve

A limit can be the frequency of a curve, for example of a ring oscillator or a clock. In **Project settings**, **Analog simulation**, **Limits on the
curves**, choose **Frequency** under *What is read* and write the lowest or the highest value in Hz. In Monte Carlo it is a measurement like the others.

NanoMuck counts how often the curve rises through the middle between its lowest and its highest value. Noise on a slow edge does not count
twice. The middle one of the last five periods is the answer, so a slow start does not matter. Let the range hold at least five periods that are about equal,
and the curve must swing up to the end of the range. If not, the limit is missed with the words *no regular beat found*. Then look at the curve: the circuit did not
start, it stopped, or the run is too short. A high peak at the start moves the middle: begin the range (*From*) behind it. Only a **Transient** analysis has a frequency.

In a Monte Carlo run a sample without a regular beat counts as missed. The report names it, and it is not in the average. The curve of the first such
sample is among the files of the run.

A limit or a measurement can only read a signal that the simulation records. For another one the settings say so below the entry, and **Record v(…)**
adds it to the signals. This button is there only when the circuit file has the node, or for `i(…)` the voltage source, for certain: outside of every `.subckt` and
not only in an included file. For a drawing, write the signal into **Signals** yourself.

## Test the circuit hot, cold, slow and fast

A chip must work in summer and in winter, with a battery that is full or almost empty, and with transistors that came out of the factory faster or
slower than planned. **Run SPICE** simulates one such case. **Test hot, cold, slow, fast** simulates all of them, one after the other, and compares each
one with your limits.

1. Give the circuit at least one limit: **Project settings**, **Analog simulation**, **Limits on the curves**. Without a limit no case could be judged.
2. Press **Test hot, cold, slow, fast…** in **Analysis settings**, or below the limits in **Project settings**. It opens the card with the choices in
   **Characterization & signoff**. Or press Ctrl+Shift+P and type *hot*. The test takes the saved settings, so the button waits until you have saved
   what you typed.
3. Choose the **Corners** of the process kit, up to three **Temperatures** (an empty field is left out) and the **Supply**. The line beside the button
   says how many runs that makes: `5 x 3 x 3 = 45 runs`. More than 200 are refused.
4. Press **Test hot, cold, slow, fast**. When the circuit file has another supply voltage than the card, nothing starts yet: the card shows the new
   voltages, and you press again. **Stop** ends the run at once, also in the middle. The cases that are done are then not shown. After a stop
   or a failure, **Run again** starts the same choices once more.

**How long it takes.** On the developer's PC on 27 December 2026 one case of a small SKY130 circuit took 20 to 24 seconds, so 45 cases took 15 to 18
minutes. One case with GF180MCU took 4 seconds. Fewer corners or temperatures make the test shorter.

The circuit, the analysis and the limits are those of **Run SPICE**, so the drawing goes first when the project has one. Your choices are not written
into the project: they stand in the record of the run, and the card begins with those of the last one.

**What can be the supply.** The list has each voltage source that holds one constant value, for example `Vdd vdd 0 1.8` or `Vdd vdd 0 dc 1.8`, outside of
every `.subckt`. When its value is a parameter (`Vdd vdd 0 {VSUP}`), the list has the `.param VSUP=1.8` instead, if it stands alone on its line and only
once. A source with a curve (`PULSE`, `PWL`, `SIN`), with an `ac` value, or one that a DC sweep moves is not in the list. The chosen one is tried at 0.9, 1.0 and
1.1 times its value. **Every other source stays as it is**: an input `PULSE(0 1.8 …)` still goes up to 1.8 V when the supply is 1.62 V. If the input
should follow the supply, write the same parameter into both: `PULSE(0 {VSUP} …)`. Choose *Leave the supply as it is* when none of them is the supply.

**Limits and the supply.** An output that goes up to the supply is higher and lower with it: a supply of 1.8 V is tested at 1.62 V, 1.8 V and 1.98 V.
A limit that is made for 1.8 V only, such as 1.71 to 1.89 V, is then missed, although the circuit is good. Give such a limit room for the lowest and the
highest supply, or choose *Leave the supply as it is*. The samples **GF180MCU Node Lab** and **IHP SG13G2 Node Lab** have such a limit for their high output.

**The result** is a table. Each limit has its lowest, typical and highest value and the case in which it was worst. Press a limit to see all its cases, the worst
first. The run is red when a case is outside a limit, and its message names the worst case. A case for which ngspice finds no solution is *Not solved*: its
reason stands beside it, the other cases go on, and the limit is not counted as inside. A mistake in the circuit itself, such as a gate without a wire,
ends the run at the first case and names its line. The numbers of all cases are kept in `cases.json`. The curves
are kept only for the typical case and for the worst case of each limit, because 45 of them would fill the disk.

This is a simulation with the models of the kit, not a promise about the finished chip. In a corner only the transistors change: resistors and capacitors of
the kit stay typical. A circuit file that sets its own temperature (`.temp`) or loads its own models (`.lib`, in a project with a process kit) is
refused, because every case would have the same ones. How much two equal transistors differ from each other is the question of Monte Carlo.

## Layout and verification

Projects with a layout have **Open layout in Magic** beside the analysis settings.

**Start the layout from the drawing** stands beside it while the layout is still empty, and also at the top of the Layout view. It needs a layout
file (`.mag`) and the drawing (`.sch`) to compare it with, both under *Project settings*, *Analog layout & extraction*. The drawing needs pins (ipin,
opin or iopin), because the layout gets them, too. Magic then makes every part of the drawing in its size, and NanoMuck sets the
parts out in rows: p-channel transistors above, n-channel ones below, the pins on the left. What stays with you is the real layout work: put the
parts where they belong, turn them if that helps, and draw the wires.

A layout that has something in it is never written over. Go on with it in Magic. To start one from the drawing, write another layout file under
*Project settings*, *Analog layout & extraction*.

The start uses the Magic that you chose under *Design suite*. IHP SG13CMOS5L always uses the Magic of its own LibreLane.

When the empty layout is open in Magic, stop Magic first: it would not show the new parts. Do you want to keep something that you have drawn there?
Save it under another name before that, because only an empty layout can be started.

A circuit inside the drawing that has a layout of its own beside this one, for example `half.mag` for `half.sch`, is not made anew. Your own layout
stands in its place, and its file is not changed. When its layout is still empty and open in Magic, save there what you want to keep, and stop
Magic: with something in it, it is your own layout.

Magic knows only one cell with each name. Two files with one name in two folders are two cells for Magic, even when both are exactly the same. When such
a layout is opened, Magic gives one of them another name, such as `quarter__0`, and the comparison with the drawing can fail. Magic says this only then,
so NanoMuck looks before the start.

Your `half.mag` may contain a cell `quarter`, for example from a library beside the project, while the drawing has a circuit `quarter` without a layout
of its own. Then the layout is not started, and both are named. Are they the same circuit? Put a copy of that `quarter.mag` beside the new layout, and
copies of its parts, which the message names. The copy is only your answer: the new layout uses the file that `half.mag` uses, so change `quarter` there,
not in the copy. Are they not the same? Give the circuit in the drawing another name.

When another cell with the name of such a part lies beside the new layout already, give one of the two another name in Magic and start again: the next
message names the files to copy. When the two `quarter.mag` or their parts differ in more than the time of the save, the layout is not started either: keep
the right one, and put a copy of it in the place of the other.

You can draw with a part in a folder outside the project, such as `../../cells`. But **DRC + Extract + LVS** reads only files of the project: it stops and
names the file. Put that folder into the project, and give its place in Magic. When the file lies in a folder that also holds your project, put a copy of the
file into the project, and copies of the parts that it uses. When Magic would take a file of the project instead, the message names that file and asks
whether it is the right one. The message at the end of the start says already which files lie outside, and so do **C transient** and **RC transient** as
long as no check has passed. A file with the same name in the main folder of the project is not taken in its place, unless both are the
same drawing with the same parts. Then the check reads the file in the main folder. When one of the two changes, the old check no longer counts.

With a full address, such as `/mnt/c/cells`, the check goes on when the file is there, because Magic reads it itself. NanoMuck does not see when that file
changes, so run the check again then. When the file is gone, for example after a folder was renamed or moved, and the main folder has a file with the same
name, the check asks whether that is the right one. The check also goes on when the process kit has a part with the same name: Magic takes the one of the kit.

Sometimes there is no file at the place that a drawing names, and it is not clear which file of the project is meant. Then the check stops and names what it
found. Give the place of the right file in Magic.

When the file of a part of your own layout is missing, the new layout is not started either. Without its transistor your `half.mag` would stand there too
small. The message names the missing file and the layout that uses it. Put the file there. Do you not have it any more? Open that layout in Magic, and put a
new part in its place. The same happens when your layout uses a part that the process kit does not have: put another part there.

This also holds for a cell with the name of a circuit in the drawing, when your layout looks for it in another folder. Only when this circuit has a layout of
its own beside the new one, the new layout is started without a message, and uses that one.

NanoMuck cannot look into a folder that begins with `~` or a variable such as `$HOME`. The layout is started then, and the message at the end names the part
and the folder: look in Magic whether it is there. But when the part has the name of a circuit in the drawing without a layout of its own, the layout is not
started: give that circuit another name.

NanoMuck writes only the new parts: no block of yours, no library beside the project, and nothing
in the process kit. When such a file changes while Magic works, for example because you save it, the layout is not started, and the file is named.

A part without a layout is named, with what to do:

- **Magic cannot make it**: its model has no form in Magic. Add it by hand.
- **An ideal part**, such as a resistor with only a value: it has no layout. Put a part of the process kit in its place in the drawing, and add the
  same part in Magic.
- **Only for the simulation**, such as a voltage source: it belongs in the test circuit, not in this drawing.

A check at this point says that the circuits do not match, because the wires are still missing. Some parts also come out of Magic with small faults
of their own, such as metal that is too small or too close to its neighbour. Repair them while you draw the wires.

A layout that has only metal, and no transistor, resistor or other part, cannot be compared with the circuit. The check says so, after what the design rules
found. Place the parts first, then check again.

A limit (`checks`) belongs to one kind of analysis; a run of another kind prints *Not checked*
(see [Limits on curves](../characterization-and-signoff.md#limits-on-curves)). Use the Layout view for
**DRC + Extract + LVS**, followed by capacitance-only or RC transient analysis.
**C transient** gives the wires their capacitance, **RC transient** their resistance as well. Up to 0.5.0-rc.9 the capacitance in **RC transient**
was wrong. From the wires to the silicon it was too large (an output of a SKY130 comparator had 5.3 fF instead of 0.9 fF). Between two wires it was
missing when one of them has no name in the layout. Run it again after the update. The log says what was corrected, and the outputs of the run have
Magic's own netlist as `rc-magic.spice`.
The samples **SKY130 Op-Amp**, **PWM to Analog Lab**, **Sine DAC Lab** and both process node labs
have such a layout.
Verification and characterization are separate runs; changing a schematic or
layout requires rerunning the relevant checks.

### Compare the layout with your drawing

You need no typed netlist. Open **Project settings** and press **Configure Analog layout & extraction**. NanoMuck fills in the
process of the project, the Magic layout and the drawing of the same name, for example `layout/amp.mag` and `schematic/amp.sch`.
Check these fields:

- **Reference circuit**, **Drawing or netlist**: the drawing of your circuit, for example `schematic/amp.sch`. The drawing needs
  pins (`ipin`, `opin`, `iopin`) with the names of the layout's pins. **Name of the circuit** is the name of the file
  without `.sch`, here `amp`.
- **Simulation of the layout**, **Test drawing or netlist**: a test drawing with the symbol of your circuit, for example
  `schematic/test.sch`. The run takes the sources and loads from the drawing, and the circuit itself from the layout.
  Tick it, and the test that **Run SPICE** uses is filled in.

Each run lets Xschem write the netlist again, so the last saved drawing counts. The netlist that was compared is kept with
the result as `reference.spice`. A netlist file (`.spice`) works as before.

### Make a layout ready for a chip

A chip needs three files of a block: its layout (GDS), its outline with the pins (LEF) and a Verilog file that names
the pins and has nothing inside.

1. In Magic, make every pin of the drawing a port. What a pin does comes from your drawing in Xschem: an input, an output
   or both ways. Nothing has to be typed in Magic's console for it.
2. Press **DRC + Extract + LVS**.
3. When the check has passed, press **Make block files (GDS, LEF, Verilog)** below its result. The files go into the folder
   `layout`, with the name of the cell. A file that is there already is replaced only after your yes. The Verilog file
   stays as you corrected it while the pins are the same and what the drawing says about them stands in it.
4. Read the sentence under the button. NanoMuck knows supply pins by names like `vdd` and `VSS`. When you compare with a
   netlist that does not say what a pin does, NanoMuck takes a pin for an input when the outline shows gates on it and no
   output of a transistor (it does not show resistors), and every other one for an inout. The LEF and the Verilog file say the same.

NanoMuck itself places own blocks only in a chip for wafer.space (GF180MCU): add the files to the project of the chip, open
**wafer.space target** and press **Add own block**.

Magic's form for the 1k resistor of GF180MCU (`ppolyf_u_1k`) always draws a guard ring and has no switch for it. The form
belongs to the process kit. For a resistor without the ring, type this in Magic's console, with your own name, width and
length: `magic::gencell gf180mcu::ppolyf_u_1k_6p0 R1 w 1 l 10 nx 1 guard 0`.

## Current scope

The workbench supports single-run transient, DC and AC analysis with real ngspice,
native Xschem/Magic access and selectable process corners. In the separate
**Characterization & signoff** workspace, configured projects can run CACE, seeded
Monte Carlo and the [test in every corner, temperature and supply](#test-the-circuit-hot-cold-slow-and-fast). Monte Carlo uses the **Analysis settings** too: every sample runs the same analysis, with the same stop time and signals. A change there
changes both. The samples are made from `analog.netlist`, or from the drawing
(`analog.schematic`) when the project has no netlist; the panel names the file. **Cross-probe** connects exact named signals to supported source/native
views. These are no longer merely installed executables: adapters and project settings
exist, but each action needs its own configured inputs and inspection of real results.
See [characterization and variation](../characterization-and-signoff.md).

There is no table of the voltages at rest (`.op`) and no sweep of a `.param` yet. For the voltages at rest, take a **DC transfer sweep** of a source that
goes past its value, and read the curves there. For another value of a `.param`, change it and run again, or let Monte Carlo vary it.

Dedicated noise, loop-gain/stability,
offset, automated sizing and general analog place-and-route workflows are not exposed
here. AC magnitude/phase alone do not establish an amplifier's stability.
The PWM mixed-signal bridge is a specific one-way recorded waveform-to-SPICE handoff,
not a general bidirectional analog/digital co-simulator. Generic source-to-extracted-net
name reconciliation and target-qualified full-chip signoff remain limitations.
No example is certified tapeout-ready.

The reproducible WSL check is `python scripts/verify-analog-characterization.py`.
It creates isolated example projects under `work/` and checks actual RC AC and
SKY130 DC numerical results.
