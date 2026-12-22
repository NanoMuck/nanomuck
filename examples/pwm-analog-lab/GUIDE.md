# PWM to Analog Lab: guided lab

**You learn:** how a digital signal becomes a voltage, how the two kinds of simulation work together, and how
to check an average.

Names in **bold** are buttons and tabs in the window, or commands in the search box (press Ctrl+Shift+P and
type the name). The run buttons and the views RTL, Analog and Layout are above the editor.

## Before you start

- The text a run prints is in the panel Run output: open **Technical command and log** there.
- You need Verilator, ngspice, Magic, Netgen, KLayout and the SKY130A process files. Step 11 also needs
  LibreLane. **Setup readiness** shows what is installed.
- Choose **Examples** and the PWM to Analog Lab template. You work on your own copy; the template stays
  as it is.
- The **SKY130 Op-Amp** lab explains the amplifier. You can do this lab without it.

## File map

- [src/pwm4.sv](src/pwm4.sv): the PWM.
- [tb/pwm4_tb.sv](tb/pwm4_tb.sv): the testbench. It counts how often the output is high.
- [analog/pwm_rc_ota.cir](analog/pwm_rc_ota.cir): PWM signal, filter and amplifier for ngspice.
- [layout/sky130_ota.mag](layout/sky130_ota.mag): the layout of the amplifier.
- [reference/sky130_ota.spice](reference/sky130_ota.spice): the circuit that the layout must match.
- [tb/postlayout_pwm.cir](tb/postlayout_pwm.cir): PWM signal and filter for the runs with the circuit read from the
  layout.
- [constraints/pwm4.sdc](constraints/pwm4.sdc): the timing rules for the chip build.
- [README.md](README.md): the sums and where every limit comes from.
- The project file (`.nanomuck` or `.sbproj`): the settings of the project, including the limits (`checks`).

## Step-by-step workflow

1. **Predict.** The duty is 8 of 16 and the supply is 1.8 V. Write down the mean voltage behind the filter.
2. **Simulate the digital part.** Search for **Simulate RTL**, or press F5. The output must contain
   `PWM PASS: 512 high of 1024 samples`.
3. **Look at the signal.** Open `pwm4.vcd` from the run and add `pwm_out` and `phase`. The output is high for 80 ns
   and low for 80 ns.
4. **Carry the signal over.** Open `analog/pwm_rc_ota.cir` and press **RTL → SPICE**. Between the two lines with
   `AUTO PWM` stand the times of all changes. The same lines are now in `tb/postlayout_pwm.cir`.
5. **Simulate the analog part.** Open the **Analog** view and choose **Run SPICE**. The run output must show three
   lines with `PASS`.
6. **Read the curves.** Open `waveforms.csv`. v(FILTER) starts at 1.8 V and needs about 5 µs to come down to 0.9 V.
   Zoom in on the end: it moves up and down by about 72 mV. v(VOUT) moves with it.
7. **Break it.** In `tb/pwm4_tb.sv` change `DUTY = 4'd8` to `DUTY = 4'd14`. Save, open the **RTL** view, choose
   **Simulate RTL** and press **RTL → SPICE**. Then open the **Analog** view and choose **Run SPICE**. The digital run passes with 896 of 1024. The analog run must fail,
   because its limits belong to duty 8. Look at the curves: the filter reaches 1.575 V, but the amplifier only
   about 1.51 V. It has run out of voltage.
8. **Repair it.** Change the duty back to `4'd8`, save, and repeat the same actions in the same two views. The three `PASS` lines
   must be back.
9. **Check the layout.** Open the **Layout** view and choose **DRC + Extract + LVS**. You must see 0 rule violations
   and a match between the layout and the reference.
10. **Simulate what was drawn.** Choose **C transient**, then **RC transient**. Both use the same digital signal, with
    the amplifier read back from the layout. Each run must show three `PASS` lines.
11. **Build the digital part.** Search for **Build ASIC**. At the end you see **Build accepted** and a list of checks.
    Every one must say `passed`. This is the layout of the PWM alone.
12. **Check the end state.** Open **Problems & run history**. It must show 0 errors, and no warning that belongs to
    your design. Messages of the tools themselves are in the run review of the build.

## Expected observations

| Step | You must see | It shows you that |
| --- | --- | --- |
| 2 | 512 of 1024 | the output is high for exactly half of the time |
| 5 | mean 0.900 V behind the filter | the same half of 1.8 V, now as a voltage |
| 6 | 72 mV ripple | a filter never removes everything |
| 7 | 896 of 1024, then a failed analog run | both sides follow the same signal, and an amplifier has a limited range |
| 10 | the same three values within their limits | the drawn amplifier works like the planned one |

**The link between the two worlds:** 512 / 1024 × 1.8 V = 0.9 V. The testbench counts the first number, ngspice
measures the last one.

## Parameters and safe experiments

- **Another duty.** The mean is duty / 16 × 1.8 V. For duty 12 that is 1.35 V, and the amplifier gives about
  1.338 V. Change `DUTY` **and** the limits in `checks`: mean ± 2 %, and the ripple 1.8 V × D × (1 − D) × 0.16 with
  D = duty / 16.
- **A low duty.** Duty 4 gives 0.45 V behind the filter. Predict whether the amplifier can follow there, then
  look. Its input needs enough voltage for two transistors on top of each other.
- **Less ripple.** Change `CFILTER` to 100 pF. The ripple becomes ten times smaller, and settling ten times
  slower: the run must then last about 100 µs. This is the trade in every filter.
- **Less ripple without waiting.** Think about what a faster clock does to both numbers.

Change one thing at a time, and end with runs that pass. `CFILTER` stands in both circuit files.

## Troubleshooting

- **RTL → SPICE is grey:** it needs a digital run that passed since you opened the project. Open the **RTL** view and
  choose **Simulate RTL** first.
- **`The last digital simulation is out of date`:** you changed the Verilog after the last run. Open the **RTL** view,
  choose **Simulate RTL** again, then press the button.
- **`needs one marked AUTO PWM or AUTO SIGNALS block`:** one of the two lines with `AUTO PWM` in a circuit file was
  deleted. Copy it from the template.
- **The analog run still shows the old duty:** you simulated the digital part, but did not press **RTL → SPICE**.
- **`Verify the current saved layout` in step 10:** run **DRC + Extract + LVS** again. A layout run belongs to the files
  it has read.
- **`m=xx on .subckt line will override multiplier m hierarchy`:** ngspice says this while it reads the SKY130 models.
  It concerns parts that are placed several times at once. There are none in this circuit.
- **A tool or the process is missing:** **Setup readiness** names it and **Runtime setup** installs it.

## Completion checklist and limits

- [ ] You predicted 0.9 V before you ran anything.
- [ ] You pressed **RTL → SPICE** and found the times in the circuit file.
- [ ] You saw the analog run fail with another duty, and pass again.
- [ ] Drawing rules and layout comparison are clean, and C and RC transient pass.
- [ ] The build of the digital part is accepted.

This is a learning example, **not tapeout-ready certification**. The PWM and the amplifier are two separate layouts.
The filter is ideal, and nothing protects the pins.
