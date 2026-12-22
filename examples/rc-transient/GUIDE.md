# RC low-pass: guided lab

**You learn:** how to predict a curve, run it, put limits on it, look at it as a frequency response, and
repeat it with other part values.

Names in **bold** are buttons in the window, or commands in the search box (press Ctrl+Shift+P and type the
name). The run buttons are above the editor.

## Before you start

- The text a run prints is in the panel Run output: open **Technical command and log** there.
- You need ngspice and Xschem for steps 1 to 6, and CACE for step 7. **Setup readiness** shows what is
  installed.
- Choose **Examples** and the template **RC low-pass**. You
  work on your own copy; the template stays as it is.
- Steps 1 to 7 take seconds each. Step 8 runs 20 simulations and took about 4 minutes on the PC where
  it was tried.

## File map

- [schematic/rc_lowpass.sch](schematic/rc_lowpass.sch): the circuit as a drawing. **Run SPICE** reads this file.
- [analog/rc_lowpass.cir](analog/rc_lowpass.cir): the same circuit as text. **Run Monte Carlo** reads this file.
- [cace/rc_network.yaml](cace/rc_network.yaml): the list of conditions and limits for CACE.
- [cace/templates/settling.sch](cace/templates/settling.sch): the test that CACE runs at every condition.
- [cace/design/rc_network.sch](cace/design/rc_network.sch): the circuit alone, without sources, for CACE.
- [README.md](README.md): the sums and where every limit comes from.
- The project file (`.nanomuck` or `.sbproj`): the settings of the project, including the limits (`checks`).

## Step-by-step workflow

1. **Predict.** Open `analog/rc_lowpass.cir`. Multiply R by C. Write down the output you expect 1 ms and
   5 ms after the pulse starts.
2. **Simulate.** Choose **Run SPICE**, or press F5. The run output must show three lines with `PASS`.
3. **Read the curve.** Open `waveforms.csv` from the run. Put one cursor on v(out) at 1 ms and one at 5 ms.
   You must read about 0.632 V and 0.993 V.
4. **Break it.** Open `schematic/rc_lowpass.sch` and press **Source** to see it as text. Find the resistor `R1` and change `value=1k` to
   `value=2k`. Save and choose **Run SPICE**. The run must fail and name the first limit that is broken.
5. **Repair it.** Change the value back to `1k`, save, and choose **Run SPICE** again. It must pass.
6. **Look at it as a filter.** Open the line **Analysis settings** above the editor and set *Analysis* to **AC frequency response**, *Source name*
   to `Vin`, *Start* to `1`, *Stop* to `100k` and *Points / decade* to `40`. Press **Save analysis settings** and
   choose **Run SPICE**. Open `waveforms.csv` and press **Log X axis**: the output starts at 1 and reaches 0.707 near
   159 Hz. The angle there, the phase, is −45 degrees; it is in the same window and in `phase.csv`. The limits belong to the first kind of run, so the output says
   `Not checked` for each of them. Then set *Analysis* back to **Transient**, *Step* to `50u`, *Stop* to `30m`,
   save, and run once more. It must show the three `PASS` lines again.
7. **Try 12 conditions.** Open **Characterization & signoff**, choose **Analog characterization** and press
   **Run CACE**. CACE runs three resistors, two capacitors and two input voltages. The summary must say
   `Pass`, with a lowest value near 0.888 V and a highest near 1.097 V.
8. **Try 20 random parts.** On the same page press **Run Monte Carlo**. When it ends, read how many samples
   passed. It must be 20 of 20.
9. **Check the end state.** Open **Problems & run history**. It must show 0 errors and 0 warnings. Open
   **Results library**: every run is still there with its own curves.

## Expected observations

| Step | You must see | It shows you that |
| --- | --- | --- |
| 2 | three `PASS` lines | the program compared the curve with stated limits, not only finished |
| 3 | 0.632 V at 1 ms, 0.993 V at 5 ms | the time constant is R × C |
| 4 | a failed run that names the limit | a limit is only worth something if it can fail |
| 6 | 0.707 and −45 degrees near 159 Hz | the same two parts seen as a filter for sine waves |
| 7 | 0.888 V to 1.097 V | you can predict the corners: lowest input with the slowest parts, highest with the fastest |
| 8 | 20 of 20, between 0.987 V and 0.997 V | the highest output hardly moves, although R changes by 5 % |

**A question for step 8:** why is the highest output so steady? After five time constants only 0.7 % of the
way is missing, and a change of R changes only that small rest.

ngspice writes `Initial Transient Solution` with all voltages at 0 into its log. That is the starting
point, not the result.

## Parameters and safe experiments

- **Double the capacitor.** The time constant becomes 2 ms. Predict v(out) at 5 ms first (0.918 V).
  Change `value=1u` of C1 in the drawing and `cval` in the text file. The limits then fail, because they
  belong to a time constant of 1 ms.
- **Another limit.** Open **Project settings** or the project file and find `checks`. Every entry has a
  signal, a time and a lowest and highest value. Write one for 2 ms. Two time constants leave 13.5 %.
- **Looser parts.** In `monteCarlo` change `sigma` from 50 to 200 and run again. Look at the spread of
  the histogram before you read how many passed.

Change one thing at a time, and end with a run that passes.

## Troubleshooting

- **The run fails and names a limit:** this is the limit doing its work. Open `waveforms.csv` of that run
  and look at the named time.
- **A change in `rc_lowpass.cir` has no effect on Run SPICE:** the run reads the schematic. Change both files.
- **`Source Vin is not a top-level source`:** in step 6 the name must be the one in the circuit, `Vin`.
- **A tool is missing:** **Setup readiness** names it and **Runtime setup** installs it.
- **A result looks old:** look at date and name of the run in **Results library**. A result that belongs to
  older files is marked.

## Completion checklist and limits

- [ ] You predicted the two voltages before you ran anything.
- [ ] You saw a run fail, and you know which limit it was.
- [ ] You read −3 dB and −45 degrees near 159 Hz.
- [ ] CACE passed all 12 conditions and Monte Carlo 20 of 20.
- [ ] **Problems & run history** shows no error and no warning.

This is a learning example, **not tapeout-ready certification**. The parts are ideal. Nothing here says how
a resistor or capacitor on a real chip behaves.
