# Build your first chip

This page leads you from a template to a chip design that is built, checked and packed. You need no experience with chips.

You make a **tile**: a place of a fixed size on a chip that many people share. Tiny Tapeout collects such tiles and has the chip made. It brings
the parts that are hard for a beginner: the pads, the power, and a board to test the chip.

**First time in this window?** Start with the [first run guide](user-guide/FIRST_RUN.md) and the Counter Lab ([Examples](user-guide/EXAMPLES.md)). It
takes the same steps without the tile, and its words (clock, testbench, waveform) are used here.

> **What you have at the end.** A folder with your design that passed the build, Tiny Tapeout's own precheck and the tests of the folder, all on
> your PC. "Ready to submit" means exactly that. It is no promise that the chip works. NanoMuck never submits a design, and only Tiny
> Tapeout decides what it accepts.

## Before you start

| You need | Where you see or get it |
| --- | --- |
| The chip tools | Search (Ctrl+Shift+P) for **Runtime setup** |
| An internet connection | The first build of this process downloads about 1.7 GB (6.5 GB on disk). The first precheck and the first repository checks download more tools and Python packages |
| A GitHub account | Only for step 9 |
| A date that is still open | The shuttle TTIHP27a was open until 8 March 2027 when this was read on 17 December 2026. Look at the Tiny Tapeout app for the date and the price |

To find a command: press Ctrl+Shift+P, type its name, press Enter.

## The path

### 1. Make the project

Open the menu button, then **File** and **Examples**. Choose **Tiny Tapeout IHP Tile Lab**. Choose a **Parent folder** with a
short path and press **Create project**.

* You see the README of the project. The circuit is in `src/tt_um_wafersmith_counter.v`: a counter with eight bits.
* If not: the text below **Parent folder** says what is missing.

### 2. Simulate it

Search (Ctrl+Shift+P) for **Simulate RTL**, or press F5.

* You see in **Run output**, at the end: `PASS: tt_um_wafersmith_counter`. The waveform opens.
* If a tool is missing: search (Ctrl+Shift+P) for **Setup readiness**.

### 3. Break it, and repair it

In the source change `count + 8'd1` to `count + 8'd2`. Save (Ctrl+S) and press F5.

* You see a failed run: `FAIL: expected 5, got 10`. A test is only worth something if it can fail.
* Change it back, save, and press F5. Go on when you see `PASS` again. A failed run stays red until a good run of the same kind follows.

### 4. Let a tool read the source

Search (Ctrl+Shift+P) for **Characterization & signoff**, open **Digital checks**, and press **Run lint** on the card **RTL lint**.

* You see no entry. Lint finds suspicious places, for example wires of different width.

### 5. Say who you are

Search (Ctrl+Shift+P) for **Tiny Tapeout target**. Fill in **Title**, **Author** and **One-line description** and press **Save details**.

* You see `Project details complete.`
* These words go into the data sheet. If you publish the folder in step 9, everybody can read them.

### 6. Build the tile

Press **Build tile** in the same window. The window closes and the build starts. To watch it, search (Ctrl+Shift+P) for **RTL to GDS pipeline**.

* At the end you see **Build accepted** and a list of checks. When it says **Build completed**, the required checks passed,
  but a case that is only analysed missed the clock or a limit. Read [what that means](user-guide/ASIC_FLOW.md#read-the-result) before you go on.
* On one PC this took 2 min 56 s, without the first download.
* If it stops: search (Ctrl+Shift+P) for **Problems & run history**. The newest line says which step failed. **Open evidence** opens its report.

### 7. Read the checks

Every check in the list must say `passed`. This is what they look at:

| Check | The question |
| --- | --- |
| Design rules (DRC) | Can the factory make these shapes? Two programs look, Magic and KLayout |
| LVS | Are the shapes the same circuit as your text? |
| Setup and hold | Is every signal early enough, and stable long enough, at each clock edge? |
| Tile | Is the size right, and is each of the 43 pins at its place? |
| Official precheck | The 10 checks of Tiny Tapeout's own program |

How a build is accepted, and why a check that did not run counts against it:
[Build acceptance](RTL_TO_GDS.md#build-acceptance-fail-closed).

### 8. Make the folder, and test it

Search (Ctrl+Shift+P) for **Tiny Tapeout target** and press **Export repository**.

* You see `Exported to`, a folder and a ZIP file. They hold your source, the settings of the accepted build, the tests and a data sheet.
* If the button is grey: there is no accepted build of the present files. The line above says why. Build again.

Then press **Run repository checks**.

* You see `test: passed`, `gl_test: passed` and `docs: passed`.
* `test` runs your Python test on the source. `gl_test` runs the same test on the gates of the finished tile. `docs` reads the data sheet.

Search (Ctrl+Shift+P) for **Chip project guide**. It now says *Ready to submit*.

### 9. Give it away: your own step

1. Put the exported folder into a new public repository on GitHub. Tiny Tapeout's own checks run there. **They count, not the ones on your PC.**
2. In **Tiny Tapeout target** type the name of the repository and press **Check GitHub results**. NanoMuck reads the results and compares every
   file with your export.
3. Submit in the Tiny Tapeout app before the last day.
4. When the chip comes back, follow `docs/bringup.md` from the folder.

## Where you are: the Chip project guide

Search (Ctrl+Shift+P) for **Chip project guide** at any time. It shows seven stages, and it asks the saved results, not your memory.

| Stage | For this project it is done when |
| --- | --- |
| 1. Choose a fabrication target | The project has a target. The template brings it |
| 2. Define function, interfaces, clocks and supplies | Top module, clock and the details of step 5 are there |
| 3. Design and test the blocks | The newest simulation passed, with the present files. A test that prints `FAIL`, or that checks nothing, does not count. A project with Verilog and a circuit needs both tests |
| 4. Assemble the chip with validated pads and power | It says *provided*: Tiny Tapeout brings these parts |
| 5. Run the required checks | The newest build was accepted, with the present files |
| 6. Export a submission package | The folder was made from this build, and its three checks passed |
| 7. Follow a bring-up and test procedure | It says *your turn*. No program can do this stage |

## Your own design

1. Work in a copy that went through the path once. Then you know that the tools work.
2. Change the source in `src`. The name of the top module must start with `tt_um_`, and its ports must stay as they are.
3. Change both tests with it: `tb/tt_counter_tb.sv` for this window and `test/test.py` for Tiny Tapeout.
4. Search (Ctrl+Shift+P) for **Project settings**. Under **RTL inputs** stand the files, under **Fabrication target** the size of the tile and
   the names of the pins.

A larger example of the same kind is the **Tiny RISC-V Microcontroller**: a small computer in a tile of size 3x2, in 14 short lessons.

## What makes a result count

Old results must not make a project look further along than it is. So:

* **Files.** Every result keeps a fingerprint of the files it was made from. If you change a source, a testbench or a timing file, the later stages
  are *out of date*.
* **Settings.** Every result also keeps a fingerprint of the settings that matter for it. Another clock, size or process makes the build out of
  date. Another corner of an analog simulation does not.
* **Data sheet.** New text in the data sheet, or a change in `test/test.py`, needs a new export but no new build.
* **Export.** It counts only if it came from the present accepted build, nobody changed the folder or the ZIP afterwards, and its three checks passed.
* **Trials.** Builds of an experiment and partial builds never count as the build of the project.

| Result | Where the proof is |
| --- | --- |
| Simulation | `.wafersmith/runs/sim-…/job.json` |
| Build | `.wafersmith/runs/asic-…/`, with `wafersmith-build-evidence.json` |
| Export | `.wafersmith/submissions/ttihp27a-…/` and `.zip`, with `ttihp27a-….export.json` |
| Repository checks | In the same `.export.json`; the log is `ttihp27a-…-checks/repo-checks.log` |

## What was run, and what was not

| Date | Tile | What was run with real tools |
| --- | --- | --- |
| 19 December 2026 | Tiny Tapeout IHP Tile Lab, the files of this version | Through the background service, without the window: simulation, lint, tile build (accepted, every check `passed`, 176 s), export, and the three repository checks (passed, 110 s) |
| 17 December 2026 | The same counter, before it had a timing file of its own | Through the background service, without the window: tile build, precheck 10 of 10, the three repository checks. The folder was then put on GitHub, where all workflows passed ([details](TINYTAPEOUT.md#reference-result-ihp)) |
| 9 October 2026 | The SKY130 tile (`examples/tt-counter`, in the source only) | The whole path to *Ready to submit* as one automatic test, about 2½ minutes; precheck 15 of 15 |

Nothing was ever submitted. The steps on this page were written from the source of the window; nobody followed them by hand in the installed app yet.

**For developers:** the automatic test covers the SKY130 tile only, whose shuttle has closed. There is none for the IHP tile. It needs the source of
NanoMuck and the managed tools:

```powershell
$env:NANOMUCK_SKY130_TESTS = "1"; $env:NANOMUCK_SLOW_TESTS = "1"
.venv\Scripts\python -m pytest tests/daemon/test_native_integration.py -k first_chip
```

## Your PC and GitHub are not the same

| Part | On your PC | On GitHub, which counts |
| --- | --- | --- |
| Layout (GDS) | Built by NanoMuck with the settings of the shuttle | Built again by Tiny Tapeout's own action for the shuttle |
| Precheck | The pinned code of Tiny Tapeout, with the Magic and KLayout that the first build of this process downloaded | The same kind of check with the versions that Tiny Tapeout chose |
| `docs` | Checks the data sheet | Also makes a PDF of it |
| `fpga`, `viewer` | Not run | `viewer` shows the layout on a web page |

The exact versions are in [TINYTAPEOUT.md](TINYTAPEOUT.md#limits).

## Not on this page

* Another shuttle, or the list of all checks: [Tiny Tapeout target](TINYTAPEOUT.md).
* A whole chip of your own with pads: [wafer.space](WAFER_SPACE.md) and [pads and blocks](RTL_TO_GDS.md#4-chip-level-integration-pads-esd-pinout-power).
* Analog tiles: [notes](tinytapeout-target.md).
