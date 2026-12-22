# Counter Lab: guided lab

**You learn:** how a circuit with a clock is described, tested, broken, repaired and turned into a
chip layout, and where NanoMuck shows each result.

Commands in **bold** are in the search box: press Ctrl+Shift+P and type the name.

## Before you start

- The text a run prints is in the panel Run output: open **Technical command and log** there.
- For steps 1 to 5 you need Verilator. For step 6 you need LibreLane and the SKY130A process files.
  **Setup readiness** shows what is installed.
- Choose **Examples** and **Counter Lab**. You work on your own copy; the sample stays as it is.

## File map

- [src/counter.sv](src/counter.sv): the circuit.
- [tb/counter_tb.sv](tb/counter_tb.sv): the testbench. It stops with an error at the first wrong value.
- [constraints/counter.sdc](constraints/counter.sdc): the timing rules for the chip build.
- [README.md](README.md): what the circuit does and why it is written this way.
- The project file (`.nanomuck` or `.sbproj`): the settings of the project. **Project settings** shows them as a form.

## Step-by-step workflow

1. **Read.** Open `src/counter.sv`. Find the clock, the reset, `enable` and the line that adds one.
2. **Simulate.** Search for **Simulate RTL**, or press F5. The output has the line
   `PASS: counter reset, enable, hold and 8-bit wraparound`.
3. **Look at the waveform.** Open `counter.vcd` from the run. Add `count`, `enable` and `rst_n`.
   The counter climbs to 255, goes back to 0 and stops at 4 when `enable` falls.
4. **Let the tool read the code.** Search for **Characterization & signoff**, open **Digital checks**,
   and press **Run lint** on the card **RTL lint**. Expected: no entry.
5. **Break it, then repair it.** In `src/counter.sv` change `count + 1'b1` to `count - 1'b1`, save, and
   simulate. The run must fail with `count mismatch at cycle 1: got 255`. Open
   **Problems & run history** and follow the entry to the line in the testbench. Now undo the change,
   save, and simulate again. It must pass, and the red entry must be gone.
6. **Build the layout.** Search for **Build ASIC**. Open **RTL to GDS pipeline** to watch the stages. At
   the end you see **Build accepted** and a list of checks. Every one must say `passed`.
7. **Look inside the build.** **Inspect ASIC run steps…** opens the report of each step. **Latest gate
   schematic**, then **Browser overview**, draws the gates that came out of your source. **Results
   library** keeps the layout file (GDS).

## Expected observations

| Step | You must see | It shows you that |
| --- | --- | --- |
| 2 | the PASS line | the testbench compared 260 counts, three hold cycles and two resets |
| 4 | no entry | the tool found nothing suspicious. It does not prove that the circuit is right |
| 5 | red, then green | a test is only worth something if it can fail |
| 6 | every check `passed` | timing, design rules and the comparison of layout and circuit were all run |

**What this teaches about NanoMuck:** every run keeps its own folder, log and result. A result
that belongs to older source is marked, so a green run from yesterday never hides a change of today.

At the end open **Problems & run history** once more: no errors and no warnings of your design.
The tools also write messages of their own; those are in the run review of the build.

## Parameters and safe experiments

- **Another width.** `WIDTH` is 8. If you change it, also change the size of `count`, the two `8'`
  casts and the expected value 4 in the testbench.
- **A faster clock.** Change the period in two places: in **Project settings** and after `-period` in
  `constraints/counter.sdc`. Build again and compare the setup slack. Stop when a check fails, and
  put both numbers back.
- **A new test.** Let the testbench pull `rst_n` to 0 in the middle of counting, and check that `count`
  is 0 after the next clock edge.

Change one thing at a time, and end with a run that passes.

## Troubleshooting

- **A tool or the process is missing:** **Setup readiness** names it and **Runtime setup** installs it.
- **The simulation stops with an error you did not expect:** open the first red entry. It names file
  and line. Compare your file with the template.
- **The waveform is empty:** the setting `trace` must be `true` in the project settings.
- **A result looks old:** check the date and name of the run in **Results library**.
- **A check says `review` or `failed`:** open its step. Repair the circuit or the timing file. Do not
  loosen a rule just to make the list green.

## Completion checklist and limits

- [ ] The simulation passes, and you saw it fail once.
- [ ] Lint shows no entry.
- [ ] The build is accepted and you opened at least one report.
- [ ] You can say what `constraints/counter.sdc` promises about `enable`.

This is a learning example, **not tapeout-ready certification**. A chip also needs pads, power,
protection, and the checks of the factory or shuttle that makes it.
