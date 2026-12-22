# Sine DAC Lab: guided lab

**You learn:** how numbers become voltages, how to check a whole list of voltages at once, and what real switches
and unequal resistors do to them.

Names in **bold** are buttons and tabs in the window, or commands in the search box (press Ctrl+Shift+P and
type the name). The run buttons and the views RTL, Analog and Layout are above the editor.

## Before you start

- The text a run prints is in the panel Run output: open **Technical command and log** there.
- You need Verilator, ngspice, Magic, Netgen, KLayout and the SKY130A process files. Step 12 also needs
  LibreLane. **Setup readiness** shows what is installed.
- Choose **Examples** and the Sine DAC Lab template. You work on your own copy; the template stays as it is.
- Step 9 runs 25 simulations with transistor models. They took 13 minutes on the PC where it was
  tried, with other runs beside them.
- The **PWM to Analog Lab** makes a voltage in another way. It is the easier one to start with.

## File map

- [src/sine_dac4.sv](src/sine_dac4.sv): the controller with the sine table.
- [tb/sine_dac4_tb.sv](tb/sine_dac4_tb.sv): the testbench. It compares every number with a table typed by hand.
- [analog/sine_dac.cir](analog/sine_dac.cir): the four bits, the switches, the ladder and the load for ngspice.
- [layout/generate.py](layout/generate.py): the script that draws the layout.
- [layout/sine_dac_ladder.mag](layout/sine_dac_ladder.mag): the layout of switches and ladder, written by the script.
- [reference/sine_dac_ladder.spice](reference/sine_dac_ladder.spice): the circuit that the layout must match.
- [tb/postlayout_dac.cir](tb/postlayout_dac.cir): the bits and the load for the runs with the circuit read from the
  layout.
- [constraints/sine_dac4.sdc](constraints/sine_dac4.sdc): the timing rules for the chip build.
- [README.md](README.md): how the ladder works, the sums, and where every limit comes from.
- The project file (`.nanomuck` or `.sbproj`): the settings of the project, including the 21 limits (`checks`).

## Step-by-step workflow

1. **Predict.** The supply is 1.8 V and there are 16 numbers. Write down the voltage for number 11.
2. **Simulate the digital part.** Search for **Simulate RTL**, or press F5. The output must contain
   `PASS: 32 codes, 320 samples`.
3. **Look at the numbers.** Open `sine_dac4.vcd` from the run and look at `code` of the testbench. It counts from 0 to 15, one step every
   100 ns, and then goes through the sine table.
4. **Carry the bits over.** Open `analog/sine_dac.cir` and press **RTL → SPICE**. Find the line with `BEGIN AUTO SIGNALS`.
   It says which digital signal drives which wire. Below it stand the times of all changes.
5. **Simulate the analog part.** Open the **Analog** view and choose **Run SPICE**. The run output must show 21 lines with `PASS`.
6. **Read the curve.** Open `waveforms.csv` and look at v(OUT). You see a staircase and then a sine wave made of steps.
   Put the cursor on 1,210 ns: that is number 11, about 1.227 V. Compare it with your prediction.
7. **Break it: swap two wires.** In `analog/sine_dac.cir` change `b3_n=B3N b2_n=B2N` to `b3_n=B2N b2_n=B3N`. Save, press
   **RTL → SPICE** and choose **Run SPICE**. The run must fail. Look at v(OUT): the staircase jumps up at number 4 and
   down at number 8. The limits of all numbers where bit 3 and bit 2 differ are broken.
8. **Repair it.** Change the line back, save, press **RTL → SPICE** and choose **Run SPICE**. All 21 lines must say `PASS`.
9. **Try 25 random ladders.** Open **Characterization & signoff**, choose **Analog characterization** and press **Run Monte
   Carlo**. In every sample each resistor and each transistor is a little different. The pass fraction must be 25/25.
10. **Check the layout.** Open the **Layout** view and choose **DRC + Extract + LVS**. You must see 0 rule violations and a
    match. The layout has 13 resistors side by side and the four switch pairs below them.
11. **Simulate what was drawn.** Choose **C transient**, then **RC transient**. Each run must show 21 `PASS` lines.
12. **Build the digital part.** Search for **Build ASIC**. At the end you see **Build accepted** and a list of checks. Every
    one must say `passed`. This is the layout of the controller alone.
13. **Check the end state.** Open **Problems & run history**. It must show 0 errors, and no warning that belongs to your
    design. Messages of the tools themselves are in the run review of the build.

## Expected observations

| Step | You must see | It shows you that |
| --- | --- | --- |
| 2 | 32 codes, 320 samples | every number stands for exactly 10 clocks |
| 5 | 21 `PASS` lines | all 16 numbers and five points of the sine wave are within half a step |
| 6 | 1.227 V, not 1.2375 V | a closed switch still has some resistance |
| 7 | a staircase that is out of order | each bit has its own weight: 8, 4, 2, 1 |
| 9 | 25/25 | only the ratio of the resistors matters, and neighbours are nearly equal |
| 11 | nearly the same voltages as in step 6 | the wires are short compared with 10 kΩ |

**Two ways to the same voltage:** number 8 gives 0.9 V here. The PWM lab gets 0.9 V from a signal that is high for half of
the time. The ladder is faster and has no ripple. The PWM needs only one wire and no equal parts.

## Parameters and safe experiments

- **A larger load.** Change `CLOAD` to 5 pF. The time constant becomes about 50 ns, so after 90 ns a sixth of each step is
  still missing. Predict which of the 21 limits fails first: look for the largest jump.
- **A lower supply.** Every number follows the supply. With 1.62 V all voltages are 10 % smaller. Change the supply, `high`
  in the `AUTO SIGNALS` line and the limits: number × supply / 16 ± half a step.
- **Another process.** Open **Analysis settings**, set *PDK corner* to **Slow (ss)**, press **Save analysis settings**,
  and run. The resistors stay the same in this model and the
  switches change. Set it back to **Typical (tt)**.
- **Another wave.** Write your own 16 numbers into `src/sine_dac4.sv` and into the table of the testbench. Then change the
  five `Sine step` limits in both lists of `checks`, and `last_value_code_5` under `monteCarlo`.

Change one thing at a time, and end with runs that pass. `CLOAD` and the supply stand in both circuit files.

## Troubleshooting

- **RTL → SPICE is grey:** it needs a digital run that passed since you opened the project. Open the **RTL** view and
  choose **Simulate RTL** first.
- **`The last digital simulation is out of date`:** you changed the Verilog after the last run. Open the **RTL** view,
  choose **Simulate RTL** again, then press the button.
- **A message about the `AUTO SIGNALS` line:** the line needs one pair for each bit, and `low`, `high` and `edge`. Compare it
  with the template.
- **Nearly all limits fail:** look whether v(OUT) goes down when the numbers go up. Then an inversion is missing or
  there is one too many.
- **`Verify the current saved layout` in step 11:** run **DRC + Extract + LVS** again. A layout run belongs to the files it
  has read.
- **A change in `generate.py` has no effect:** run the script. It writes the `.mag` file, and only that file is checked.
- **`m=xx on .subckt line will override multiplier m hierarchy`:** ngspice says this while it reads the SKY130 models. It
  concerns parts that are placed several times at once. There are none in this circuit.
- **A tool or the process is missing:** **Setup readiness** names it and **Runtime setup** installs it.

## Completion checklist and limits

- [ ] You predicted the voltage of number 11 before you ran anything.
- [ ] You can say what the bits are worth, and what happens if two are swapped.
- [ ] All 21 limits pass for the circuit, and again for the layout with C and with RC.
- [ ] 25 of 25 random ladders pass.
- [ ] The build of the controller is accepted.

This is a learning example, **not tapeout-ready certification**. The controller and the ladder are two separate layouts.
Nothing protects the pins, and noise was not looked at.
