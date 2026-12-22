# SKY130 Op-Amp: guided lab

**You learn:** the whole path of an analog circuit: sums, drawing, simulation, corners, random parts,
layout, and simulating again with the circuit read back from the layout.

Names in **bold** are buttons and tabs in the window, or commands in the search box (press Ctrl+Shift+P and
type the name). The run buttons and the views Analog and Layout are above the editor.

## Before you start

- The text a run prints is in the panel Run output: open **Technical command and log** there.
- You need ngspice, Xschem, CACE, Magic, Netgen, KLayout and the SKY130A process files.
  **Setup readiness** shows what is installed.
- Choose **Examples** and the SKY130 Op-Amp template. You work on your own copy; the template stays
  as it is.
- One simulation takes about half a minute, because the transistor models are read every time. Step 7 tries
  45 conditions and step 8 runs 25 simulations. On the PC where it was tried, 12 simulations took 7 minutes.

## File map

- [schematic/follower.sch](schematic/follower.sch): the drawing that **Run SPICE** reads, with sources and load.
- [tb/monte_carlo.cir](tb/monte_carlo.cir): the same circuit as text. **Run Monte Carlo** reads this file.
- [cace/sky130_ota.yaml](cace/sky130_ota.yaml): the conditions and limits for CACE.
- [cace/design/sky130_ota.sch](cace/design/sky130_ota.sch): the amplifier alone, for CACE.
- [cace/templates/open_loop.sch](cace/templates/open_loop.sch): the measurement that CACE runs at every condition.
- [layout/sky130_ota.mag](layout/sky130_ota.mag): the layout.
- [layout/generate.tcl](layout/generate.tcl): the Magic script that made the layout.
- [reference/sky130_ota.spice](reference/sky130_ota.spice): the circuit that the layout must match.
- [tb/follower.cir](tb/follower.cir): sources and load for the runs with the circuit read from the layout.
- [README.md](README.md): the sums and where every limit comes from.
- The project file (`.nanomuck` or `.sbproj`): the settings of the project, including the limits (`checks`).

## Step-by-step workflow

1. **Predict.** Read the sums in `README.md`. Write down the supply current and the shortest time for a step
   of 0.1 V.
2. **Open the drawing.** Open `schematic/follower.sch` and choose **Open in native Xschem**. Find the input pair,
   the mirror and the wire from `VOUT` back to the gate of M2. Close Xschem.
3. **Simulate.** Open the **Analog** view and choose **Run SPICE**. The run output must show three lines
   with `PASS`.
4. **Read the curves.** Open `waveforms.csv`. At 59 ns v(VOUT) is about 0.996 V while v(VINP) is 1.0 V. At 109 ns it
   is about 0.898 V while the input is 0.9 V. The difference is the error from the sums.
5. **Try a slow process.** Open the line **Analysis settings** above the editor, set *PDK corner* to **Slow (ss)**, press **Save analysis settings**, and choose
   **Run SPICE**. It must pass again, with about 0.996 V and 0.897 V. Set the corner back to **Typical (tt)** and save.
6. **Find the input range.** Set *Analysis* to **DC transfer sweep**, *Source name* to `VINP`, *Start* to `0.2`, *Stop* to
   `1.8` and *Step* to `0.02`. Save and choose **Run SPICE**. From 0.2 V to about 1.45 V the output differs
   from the input by less than 20 mV. Above that it bends away: 30 mV too low at 1.5 V and 257 mV at 1.8 V. The limits belong to the other kind of run, so the output says
   `Not checked`. Then set *Analysis* back to **Transient**, *Step* to `20p` and *Stop* to `110n`, save, and run once
   more. The three `PASS` lines must be back.
7. **Try 45 conditions.** Open **Characterization & signoff**, choose **Analog characterization** and press
   **Run CACE**. It runs five kinds of process, three temperatures and three supplies. All four rows of the
   summary must say `Pass`.
8. **Try 25 random circuits.** On the same page press **Run Monte Carlo**. Two transistors that are drawn alike are
   never exactly alike; every sample draws other small differences. Read the pass fraction. It must be 25/25.
9. **Check the layout.** Open the **Layout** view and choose **DRC + Extract + LVS**. DRC checks the drawing rules of
   the factory. Extract reads the circuit back from the layout. LVS compares it with the reference. You
   must see 0 rule violations and a match. You can look at the layout with **Open in native Magic**.
10. **Break it.** Open `reference/sky130_ota.spice`. In the line `XM4` change the second name from `MIRROR` to
    `IREF`. Save and choose **DRC + Extract + LVS**. The run must fail with a mismatch between layout and reference.
11. **Repair it.** Change the name back to `MIRROR`, save, and run **DRC + Extract + LVS** again. It must match.
12. **Simulate what was drawn.** Choose **C transient**, then **RC transient**. The first adds the small capacitors
    between the wires of the layout, the second also their resistance. Each run must show three `PASS` lines.
13. **Make the layout yourself.** Read "How the layout was made" in `README.md`. Then open `layout/generate.tcl` and lift the bar of
    `VDD` by 300 units (1.5 µm): change every ` 8000` to ` 8300`. The number stands in four lines: three begin with
    `wire metal2`, and the last one of them has it twice; the fourth is `pin VDD`. Save. Open **Terminal** and run this line:

    ```text
    magic -dnull -noconsole -rcfile $PDK_ROOT/$PDK/libs.tech/magic/$PDK.magicrc layout/generate.tcl
    ```

    It takes a second. Near the end you must see `SB_DRC_HIER=0` and `SB_DRC_FLAT=0`: no broken rule. Now `layout/sky130_ota.mag` is
    your own. Run **DRC + Extract + LVS**, **C transient** and **RC transient** again. All must pass, because you made two
    wires longer and changed no connection.
14. **Check the end state.** Open **Problems & run history**. It must show 0 errors and 0 warnings. Open
    **Results library** and look at v(VOUT) of the runs of step 6, C and RC one after the other.

## Expected observations

| Step | You must see | It shows you that |
| --- | --- | --- |
| 4 | 4 mV error at 1.0 V | the gain is about 72; the error is the price of a small gain |
| 5 | nearly the same values | feedback hides most of the difference between two kinds of process |
| 6 | a straight part and two bends | an amplifier works only where each transistor has enough voltage |
| 7 | gain near 35 to 39 dB, margin above 80 degrees | gain and speed change with temperature, but stay above the limits |
| 8 | 25/25 | small random differences move the output by up to about 24 mV |
| 10 | a mismatch | the comparison notices one wrong wire |
| 12 | almost the same curves as in step 4 | the wires of this small layout cost little at this load |
| 13 | 0 broken rules, a match, and three `PASS` lines twice | a layout is a list of places and shapes, and the checks tell you if it is still the same circuit |

## Parameters and safe experiments

- **Another load.** Change `CLOAD` from 100 fF to 1 pF in the drawing. Ten times the load makes the step about
  ten times slower: 100 V/µs becomes 10 V/µs. The output must still settle within 50 ns.
- **Lower supply.** Change `VDD` in the drawing to 1.62 V and choose the corner **Slow (ss)**. Repeat step 6. The upper
  bend comes 0.1 to 0.3 V earlier.
- **Your own limit.** Add an entry to `checks` in the project file, for example v(VOUT) at 10 ns.

Change one thing at a time, and end with a run that passes. The drawing, `tb/monte_carlo.cir`, the reference
and the CACE drawing hold the same transistors. If you change a size in one, change it in all, and the layout
no longer matches.

## Troubleshooting

- **A model or the process is missing:** **Setup readiness** names it and **Runtime setup** installs it.
- **The run fails and names a limit:** open `waveforms.csv` of that run and look at the named time.
- **`Verify the current saved layout` in step 12:** the layout, the reference or the settings changed after the last
  check. Run **DRC + Extract + LVS** first.
- **`m=xx on .subckt line will override multiplier m hierarchy`:** ngspice says this while it reads the SKY130 models.
  It concerns parts that are placed several times at once. There are none in this circuit.
- **`Starting dynamic gmin stepping`:** a note, not an error. ngspice needed a second way to find the start voltages.
- **A change in `tb/monte_carlo.cir` has no effect on Run SPICE:** that run reads the drawing.

## Completion checklist and limits

- [ ] You compared your predicted current and step time with the simulator.
- [ ] You know the input range and what happens outside it.
- [ ] CACE passed 45 conditions and Monte Carlo 25 of 25.
- [ ] You saw the comparison of layout and reference fail once, and match at the end.
- [ ] C and RC transient pass the same limits as the drawing.
- [ ] You made the layout again from its script, with one change of your own.
- [ ] **Problems & run history** shows no error and no warning.

This is a learning example, **not tapeout-ready certification**. It has no protection against static
electricity, no bias circuit and no pads. Noise and ageing were not looked at.
