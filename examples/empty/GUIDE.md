# Empty project: guide

**You learn:** how to start your own design, tell NanoMuck what your files are, and run them.

Commands in **bold** are in the search box: press Ctrl+Shift+P and type the name.

## Before you start

- **New project** asks for a starting workflow. This guide uses **Digital RTL**, which
  is already chosen. The table below says what the others write.
- For a simulation you need Verilator, for a chip build LibreLane and the files of a process.
  **Setup readiness** shows what is installed.
- The starting files are small examples. Replace them with your own design, piece by piece.

## File map

- [README.md](README.md): what this project is.
- The project file (`.nanomuck` or `.sbproj`): the settings of the project. **Project settings** shows them as a form.
- The starting files depend on the workflow:

| Workflow | Starting files | What can run at once |
| --- | --- | --- |
| Digital RTL | circuit, test, timing rules, notes | the simulation |
| Analog SPICE / schematic | RC circuit as text, blank drawing, notes | the circuit simulation |
| Mixed-signal starting files | both of the above; they are not connected | both simulations, one at a time |
| Physical layout drawing | blank layout, notes | nothing until you draw |
| Host software, firmware | programs and their build files | nothing by itself; use **Terminal** |
| Custom / completely empty | none | nothing until you add files |

## Step-by-step workflow

These are the steps for **Digital RTL** with the names that the dialog offers.

1. **Read.** Open `src/my_design.sv`. It counts clock edges while `enable` is 1.
   `tb/my_design_tb.sv` is its test.
2. **Simulate.** Search for **Simulate RTL**, or press F5. The output has the
   line `PASS: starter reset, count and hold`.
3. **Break it, then repair it.** In `src/my_design.sv` change `count + 4'd1` to `count + 4'd2`, save and
   simulate. The run must fail with `count failed: got 6`. Undo the change, save and simulate again.
4. **Add a file of your own.** Right-click the folder `src` in the Explorer and choose **New file…**.
   Files that you copy into the folder with Windows appear there too.
5. **Say what the file is.** Search for **Project settings**. Under **RTL inputs** add its path to
   `sources`, one path in each line. A file comes before the files that use it. Press
   **Validate & apply**.
6. **Build the layout.** If you ticked **Configure … ASIC build** in the dialog, search for
   **Build ASIC**. If not, first fill in **Digital ASIC build** in the same window:
   - the process, the cell library and the clock;
   - tick **Set: Size of the chip** and type `[0, 0, 100, 100]`, for GF180MCU `[0, 0, 150, 150]`. Without it
     the chip gets as small as this little circuit, and the power lines do not fit;
   - tick **Set: Timing file** and type `constraints/my_design.sdc`.

   At the end you see **Build accepted**. The **Chip project guide** shows what is done and what comes
   next.

## Expected observations

| Step | You must see | It shows you that |
| --- | --- | --- |
| 2 | the PASS line | the test checked the reset, three counts and one pause |
| 3 | red, then green | a test is only worth something if it can fail |
| 5 | no message beside the field | the path has the right form. The next run shows whether the file is there |

## Parameters and safe experiments

- **More in the test.** The starting test looks at three moments only. Let it count past 15, where the
  counter goes back to 0.
- **Another clock.** `always #(10/2.0) clk=~clk;` in the test makes a clock of 10 ns. The file with
  the timing rules has the same number. If you build a chip, so has `periodNs` in **Digital ASIC build**.
  Change all of them.
- **The size of the chip.** `dieArea` in **Digital ASIC build** is the room in micrometres. The
  starting size is small. If your design does not fit, write larger numbers, or take the entry out:
  then the build chooses the size from the number of cells. That works from a few hundred cells on.
- **Scripts.** **Terminal** opens the project folder in the Linux tools. Write paths in a script
  relative to the script, then it works from every folder.

Change your own copy only. What **New project** offers stays as it is.

## Troubleshooting

- **A run button is grey:** the settings do not name a top module and a file yet, or the tools are
  missing. The Project overview says which of the two it is.
- **A module or file is not found:** add the file to `sources` in **Project settings**.
- **A red entry in Problems & run history:** open it. It leads to the line in your file.

## Completion checklist and limits

- [ ] The run passes, and it fails when you break the circuit.
- [ ] **Problems & run history** has no errors and no warnings of your design.

A passed simulation shows that your test found nothing. It is **not tapeout-ready certification**:
a chip also needs timing, design rules, the comparison of layout and circuit, and the acceptance of
the factory.
