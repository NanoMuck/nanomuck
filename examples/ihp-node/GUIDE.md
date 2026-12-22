# IHP SG13G2 Node Lab: guided lab

**You learn:** how the same steps look on IHP SG13G2: a digital part from source to layout, and an inverter from
circuit to layout and back.

Names in **bold** are buttons and tabs in the window, or commands in the search box (press Ctrl+Shift+P and
type the name). The run buttons and the views RTL, Analog and Layout are above the editor.

## Before you start

- The text a run prints is in the panel Run output: open **Technical command and log** there.
- The process files of IHP SG13G2 are an extra download. **Process nodes** must say that the node is
  installed. If it does not, it names the way to install it.
- You also need Verilator, ngspice, Magic, Netgen, KLayout and LibreLane. **Setup readiness** shows what is
  installed.
- Choose **Examples** and the IHP SG13G2 Node Lab template. You work on your own copy; the template stays as it is.

## File map

- [src/counter.sv](src/counter.sv): the digital part, an 8-bit counter.
- [tb/counter_tb.sv](tb/counter_tb.sv): its testbench. It stops with an error at the first wrong value.
- [constraints/counter.sdc](constraints/counter.sdc): the timing rules for the chip build.
- [analog/inverter.cir](analog/inverter.cir): the inverter as text, with supply, input and load.
- [layout/inverter.mag](layout/inverter.mag): the layout of the inverter.
- [layout/generate.py](layout/generate.py): the script that wrote the layout, with a rule beside each distance.
- [reference/inverter.spice](reference/inverter.spice): the circuit that the layout must match.
- [tb/inverter.cir](tb/inverter.cir): supply, input and load for the circuit read from the layout.
- [README.md](README.md): the sums, the limits and the sources of all names.
- The project file (`.nanomuck` or `.sbproj`): the settings of the project, including the limits (`checks`).

## Step-by-step workflow

1. **Simulate the counter.** Search for **Simulate RTL**. The output has the line
   `PASS: counter reset, enable, hold and 8-bit wraparound`.
2. **Predict the inverter.** Open `analog/inverter.cir`. The input goes from 0 to 1.2 V at 1 ns and back at
   5.1 ns. Write down the output at 4 ns and at 9 ns.
3. **Simulate it.** Open the **Analog** view and choose **Run SPICE**. The run output must show two lines with `PASS`.
4. **Read the curves.** Open `waveforms.csv`. v(out) is about 0 V at 4 ns and about 1.2 V at 9 ns. At each
   edge of the input it goes a little beyond the supply for a moment.
5. **Try a slow process.** Set *PDK corner* to **Slow (ss)**, press **Save analysis settings**, and choose
   **Run SPICE**. Both lines must say `PASS` again, and the edges are slower.
6. **Go back to the typical process.** Set *PDK corner* to **Typical (tt)**, press **Save analysis settings**,
   and choose **Run SPICE**. The curves must be those of step 4 again.
7. **Check the layout.** Open the **Layout** view and choose **DRC + Extract + LVS**. The run output must say:
   `Magic design rules: 0 finding(s)`, `Foundry design rules` with `0 finding(s)`, and
   `Netgen: layout and reference match (2 devices, 4 nets and 4 pins)`.
   IHP brings a second comparison, so you must also see `KLayout: layout and reference match`.
8. **Look at it.** Open `layout/inverter.mag` and choose **Open in native Magic**. The n transistor is below, the
   p transistor above in its well. Find the one strip of polysilicon that is the gate of both. End with
   **Stop session**, without saving.
9. **Break it.** Open `reference/inverter.spice`. In the line `XMN` change `w=0.5u` to `w=0.6u`. Save and
   choose **DRC + Extract + LVS**. The run must fail, and its message must name a device with other parameters
   than in the reference.
10. **Repair it.** Change the width back to `w=0.5u`, save, and run **DRC + Extract + LVS** again. It must match.
11. **Add the capacitors.** Choose **C transient**. It simulates the drawn circuit with the small capacitors
    between its shapes. The run must show two lines with `PASS`.
12. **Add the resistors.** Choose **RC transient**. Now the resistance of the wires counts too. The run must show
    two lines with `PASS`.
13. **Build the counter.** Search for **Build ASIC**. At the end you see **Build accepted** and a list of checks.
    Every one must say `passed`.
14. **Check the end state.** Open **Problems & run history**. It must show 0 errors and 0 warnings of your
    design.

## Expected observations

| Step | You must see | It shows you that |
| --- | --- | --- |
| 1 | the PASS line | the counter is the same on every process |
| 3 | two `PASS` lines | the transistor models of IHP SG13G2 are loaded |
| 5 | slower edges, the same end values | the corner changes the speed, not the logic |
| 7 | 0, 0 and a match | the drawing obeys the rules and is the circuit you simulated |
| 9 | a failed comparison | the check looks at sizes, not only at wires |
| 11 and 12 | the same end values as in step 4 | the drawn circuit does the same work |
| 13 | every check `passed` | timing, design rules and the comparison of the chip part were run |

## Parameters and safe experiments

- **More load.** Change `Cl` from `10f` to `100f` in `analog/inverter.cir`. The edges become slower. Do the
  two limits still hold?
- **Equal widths.** Give both transistors 0.5 µm. Choose the analysis **DC transfer sweep** with source `Vin` and look
  where the output crosses half the supply. The p transistor is weaker now, so that point moves down.
- **Another layout.** Change a distance in `layout/generate.py`, run the script with Python, and check the
  layout again. A distance below the rule must give a finding.

Change one thing at a time, and end with a run that passes. The netlist, the reference and the layout hold the
same two transistors: if you change a size in one, change it in all three.

## Troubleshooting

- **A model or a file of the process is missing:** the message names the file and the way to install it.
- **`Verify the current saved layout` in step 11 or 12:** the layout changed after the last check. Run
  **DRC + Extract + LVS** first.
- **The run fails and names a limit:** open `waveforms.csv` of that run and look at the named time.
- **The layout check names a rule:** open `drc.json` in **Results library**. It lists the rule, its text and the
  number of places.
- **`KLayout LVS is no match` while Netgen matches:** open `klayout-lvs.log` of the run. KLayout reads the circuit
  from the finished layout file again, with IHP's own rules.

## Completion checklist and limits

- [ ] The counter passes its testbench, and its build is accepted.
- [ ] The inverter passes both limits at two corners.
- [ ] You saw the comparison of layout and circuit fail once, and match at the end.
- [ ] C and RC transient pass the same limits as the circuit.
- [ ] **Problems & run history** shows no error and no warning of your design.

This is a learning example, **not tapeout-ready certification**. A chip also needs pads, protection, and the
checks of the factory or shuttle that makes it.
