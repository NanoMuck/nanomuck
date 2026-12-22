# Tiny Tapeout IHP Tile Lab: guided lab

**You learn:** the whole way from a small circuit to a folder that Tiny Tapeout accepts as a project.

Commands in **bold** are in the search box: press Ctrl+Shift+P and type the name.

## Before you start

- The text a run prints is in the panel Run output: open **Technical command and log** there.
- For the simulation you need Verilator. The build uses the process `ihp-sg13cmos5l` with a LibreLane
  of its own. **The first build downloads about 1.7 GB** (6.5 GB on disk) and can take well over ten
  minutes. Later builds use what is there.
- Do **Counter Lab** first. This one takes its words (clock, reset, testbench) as known.

## File map

- [src/tt_um_wafersmith_counter.v](src/tt_um_wafersmith_counter.v): the circuit. The names of the
  pins are fixed by Tiny Tapeout, and the module name must start with `tt_um_`.
- [tb/tt_counter_tb.sv](tb/tt_counter_tb.sv): the testbench for the window.
- [test/test.py](test/test.py): the same kind of test in Python. Tiny Tapeout runs it on GitHub.
- [constraints/tt_um_wafersmith_counter.sdc](constraints/tt_um_wafersmith_counter.sdc): the timing
  rules for the build. The export takes this file along.
- [README.md](README.md): the pins and one recorded build.

## Step-by-step workflow

1. **Simulate.** Search for **Simulate RTL**, or press F5. The output has the line
   `PASS: tt_um_wafersmith_counter`.
2. **Let the tool read the code.** Search for **Characterization & signoff**, open **Digital checks**,
   card **RTL lint**, and press **Run lint**. Expected: no entry.
3. **Break it, then repair it.** In the source change `count + 8'd1` to `count + 8'd2`, save and
   simulate. The run must fail with `FAIL: expected 5, got 10`. Undo the change, save, and simulate
   again. It must pass.
4. **Enter your name.** Open **Tiny Tapeout target (build, check, export)…**. Fill in **Author** with
   the name that may appear in the public data sheet, and press **Save details**. Until then
   **Problems & run history** shows one reminder: "Enter your name before the export."
5. **Build the tile.** Press **Build tile** in the same window. At the end you see **Build accepted**.
   Every check must say `passed`: timing, design rules, the comparison of layout and circuit, the 43
   pins, and the official precheck with its 10 checks.
6. **Export.** Open the target window again and press **Export repository**. You get a folder and a ZIP
   file, with your source, the settings, the tests and a data sheet.
7. **Run the tests of the folder.** Press **Run repository checks**. `test`, `gl_test` and `docs` must
   say `passed`. `gl_test` runs the Python test on the gates of your finished tile.
8. **See where you are.** **Chip project guide (7 stages)…** shows which stages are done and what
   comes next.

## Expected observations

| Step | You must see | It shows you that |
| --- | --- | --- |
| 1 | the PASS line | the tile counts up, down, and stops |
| 3 | red, then green | the testbench notices a wrong step |
| 5 | every check `passed` | the tile fits Tiny Tapeout's frame and the rules of the process |
| 7 | three times `passed` | the folder works without NanoMuck |

While it builds, LibreLane writes warnings about the files of the process into its own log. They are
about IHP's kit and not about your design.

**What this teaches about NanoMuck:** the build uses the settings that Tiny Tapeout itself uses, and
an export is only possible from an accepted build of exactly the present files.

## Parameters and safe experiments

- **Another step.** Use `ui_in[2]` to count in steps of two. Give the new pin a name in the project
  settings, remove it from the list of unused inputs, and add a check to both tests. Both must pass.
- **The spare pins.** The eight `uio` pins are inputs here. Let one of them show whether the count is 0.
  It then needs a 1 in `uio_oe`.

Change one thing at a time, and end with a run that passes.

## Troubleshooting

- **The build stops because the process is missing:** **Process nodes (PDKs)…** shows its state. The
  first build needs an internet connection.
- **Export repository cannot be pressed:** the window says why. Either the author is missing, or there
  is no accepted build of the present files.
- **A repository check fails after a change:** change `test/test.py` together with the circuit. It has
  to expect the new behaviour.

## Completion checklist and limits

- [ ] The simulation passes, and you saw it fail once.
- [ ] The tile is accepted and the precheck passed.
- [ ] The three repository checks passed.
- [ ] You know who decides about the shuttle: Tiny Tapeout, not this program.

This is a learning example, **not tapeout-ready certification**. An exported folder is not a booked
place. The checks that count are the ones Tiny Tapeout runs after you submit.
