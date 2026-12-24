# Simulate a digital design

A simulation runs your circuit on the PC before anything is built. The **testbench** is a second Verilog module that
drives the inputs and compares the outputs with what they should be. NanoMuck compiles both with **Verilator**, runs the
result and keeps its messages and its waveform.

On this page: [run a simulation](#run-a-simulation), [read the result](#read-the-result),
[break it and repair it](#break-it-and-repair-it), [what a pass means](#what-a-pass-means),
[files that the code reads](#files-that-the-code-reads),
[a second simulator](#a-second-simulator), [if it does not work](#if-it-does-not-work).

## What you need

- A project with a testbench. Every digital example has one. In a project of your own, choose the top module of the testbench in
  **Project settings**, part **Simulation**. The list below the field shows the modules of your files, the tests first; you can
  also type the name. A module may have another name than its file.
- Verilator. On Windows it runs in the Linux environment that **Runtime setup** installs; the service of NanoMuck starts it
  there. You do not open Linux yourself.

## Run a simulation

1. Open the project. A new one from the **Counter** example is a good start.
2. Press **F5**. The same run starts from **Run simulation** in the top bar, from **Simulate** above the editor, and when you
   search (Ctrl+Shift+P) for **Simulate RTL**. The file you are editing is saved first.
3. A project that was not made on this PC asks once **Run code from this project?** A testbench is a program. Say yes only if you
   trust who made it ([Trusting a project](WORKSPACE.md#trusting-a-project)).
4. When two files of the project hold a module of the same name with different text, NanoMuck asks first which one counts. Press **Use** with the name of
   the file: the other one goes out of the list of files and stays in the project. Then start again. With **Start all the same** the simulator takes the
   first file of the list, and the result names this file and says *Needs review*, not *Passed*. You are asked again when one of the files changes. **Cancel** starts nothing.
5. The panel **Run output** opens at the bottom. It shows the time and how much the run has written. **Stop** ends a run that takes too long. What it
   wrote until then is kept: the waveform can be opened, and the panel names the folder. From 1 GB on the panel says that the run is large. Then
   the test often never reaches `$finish`.

The top bar button names the next step of the project, so it can have another label, for example **Build chip**. F5 always starts the simulation.

## Read the result

**Run output** shows, from top to bottom:

| You see | It means |
| --- | --- |
| **Verilator ready**, with its version | The simulator answers. If it does not, **Open Runtime setup** is beside the reason |
| **This session** | The run you just started |
| **Last recorded run** | No run in this session yet: this is the newest saved one. **Out of date** says which part of the project changed since |
| The first error with its file and line, sometimes with what to do | What the compiler or the testbench said. **Open** with the file and line goes there. More errors are in a list below; the whole text is in the log |
| **Open waveform (…)** and the other outputs | The files of this run. **Show in Results** lists them in the Results library |
| **Technical command and log** | The exact commands, to copy, and every line the tools printed |

A run that wrote a waveform also opens it as a new tab. While you type, the tab stays behind and a message offers it.
[Waveforms](WAVEFORMS.md) explains the viewer.

Errors are in **Problems** too (Ctrl+Shift+M). Click one to go to the line in the source. Warnings of the compiler do not stop a
simulation. They are in **Problems** as well, also after a run that passed: read them once, because they often name a real mistake.

## Break it and repair it

A test is worth something only if it can fail. Try it once with the **Counter** example:

1. Open `src/counter.sv` and change `count + 1'b1` to `count - 1'b1`. Save with Ctrl+S. The Overview now marks the last result as **Out of date**.
2. Press F5. The run fails with `count mismatch at cycle 1: got 255`.
3. The top bar button now says **Open failing check**. It opens the waveform at the moment of the failure when the log names a
   time, otherwise the line in the source. After a circuit simulation, and when the test only printed `FAIL`, it opens **Run output** at the red box
   with the reason.
4. Undo the change, save, and press F5 again. The run passes and the red entry is gone.

## What a pass means

- **A finished run is not a passing test.** The run has failed when the testbench stops with an error, for example with `$fatal`,
  and also when it prints a line such as `FAIL: got 3` or `ERROR: got 3` and then ends normally. A line such as `0 errors`
  or `Tests failed: 0` is no failure.
- **A test has to say that it passed.** A testbench without `$fatal`, `$error`, `$stop` or `assert` that prints neither `PASS` nor
  `FAIL` compares nothing that anyone can see. NanoMuck then says **The test did not say whether it passed**, and the result is
  not green. Behind each check write `$fatal(1, "what is wrong")`, and at the end `$display("PASS")`.
- When the lines can mean both, for example `11 of 12 tests passed`, or `ERROR: got 3` and then `PASS`, NanoMuck shows them and
  says that it cannot tell. The same when the last line has a word such as `wrong` or `failed` and NanoMuck does not understand it.
- A pass covers the cases that the testbench tries, nothing else. **Lint**, formal checks and the reset review look at the design in
  other ways ([Characterization and signoff](../characterization-and-signoff.md)).
- A simulation of the source says nothing about timing on the chip. The chip build checks that ([ASIC flow](ASIC_FLOW.md)).

## The waveform file

The testbench writes it, with `$dumpfile` and `$dumpvars`, and `"trace": true` must be in the simulation part of the project file.
Without them the run ends normally and there is no waveform; **Run output** says which of the two is missing. NanoMuck never shows a
sample picture instead.

A large design can write very large files. `"traceDepth": 2` in the same place records only the top module and the modules in it.

## Files that the code reads

A test or a circuit can read other files by name: the contents of a memory with `$readmemh` or `$readmemb`, and a file with
`` `include ``. NanoMuck looks for them before a run starts, so a missing file is said at once, with the line that asks for it.

- Put a data file **beside the source that reads it**, or into the project folder, and write its name in the code, for example
  `$readmemb("program.mem", rom)`. The simulation, the proof and the chip build then find the same file. It needs no entry in
  the settings; the log of the run says when a file is used that is not on the list.
- A data file in another folder: write its path from the project folder (`"data/program.mem"`). The bare name (`"program.mem"`)
  works for a simulation only, and only when the file is on the list **Data files the design or the test reads**. **Problems** has
  a button that puts it there.
- Capital and small letters count. Windows does not tell `Program.mem` from `program.mem`, but the Linux of the chip build does.
- A file for `` `include `` lies beside the file that includes it, or in a folder on the list **Include folders**.
- A name that the code puts together while it runs, or that a module gets through a parameter, cannot be known for sure before.
  The run then starts, and says at its end when a file was missing. **Problems** has this reason first, and **Open failing check**
  goes to the line that names the file.

## Where the files are

Each run has its own folder, `.wafersmith/runs/<run id>/`, with its files and its record. The Explorer does not show that folder;
**Results** does. A new run never overwrites an older one.

## A second simulator

Two simulators do not read every line of SystemVerilog the same way, so a second one is a cheap extra check. Search for
**Design suite**, open the view **Tools & workflow** and choose **Simulate with Icarus**. The button beside it, **Simulate with
Verilator**, makes a run you can compare it with. F5 always uses Verilator. More on this: [Design suite](DESIGN_SUITE.md#compare-rtl-simulators).

## Circuits and layouts

In an analog project the same key runs the circuit simulation (**Run SPICE**), and in a layout project the layout check. A project
with several parts has the buttons **RTL**, **Analog** and **Layout** above the editor; they choose what F5 runs. See the
[analog workbench](ANALOG_WORKBENCH.md). Limits on curves, which make a wrong circuit fail, are in
[Characterization and signoff](../characterization-and-signoff.md#limits-on-curves).

## If it does not work

| What you see | What to do |
| --- | --- |
| **Verilator unavailable** | Choose **Open Runtime setup**. [First run](FIRST_RUN.md#the-tools) explains each state |
| The button is grey | Point at it: it says why. Often another run is still going |
| An error with a file and a line | Press **Open** with that file and line, or click it in **Problems**. Repair the first error first; the others often come from it |
| A file is on the list of files, but not in the folder | Put it back, or press **Open the list of files** and take it off the list |
| No file of the simulation has the module … | The settings name another module than your files have. The message says which modules there are. Press **Use … as top**, or choose the module in **Project settings** > **Simulation** |
| A data file was not found | The code reads the contents of a memory with `$readmemh` or `$readmemb`. Put the file beside the source that reads it: [Files that the code reads](#files-that-the-code-reads) |
| The test bench ended this run itself, with $stop | `$stop` always counts as a failure. At the end of the test write `$finish`. Behind a check it means that this check failed: use `$fatal(1, "what is wrong")` there, so that the run says it in your words |
| Between … and … an operator is missing | Two parts of an expression stand side by side. Write what connects them, for example `&` for *and* |
| The run never ends | The testbench never reaches `$finish`. Choose **Stop**, then give the testbench a limit on the number of clocks. The waveform up to there is kept and listed with its run. From 1 GB on the log says how large the run is |
| The disk is almost full, so NanoMuck stopped this run | Less than 1 GB was free, and this run had written more than that. Look if the test reaches `$finish`. The files of the run are kept: delete its folder in `.wafersmith/runs` when you do not need them. A run on a disk with room is never stopped, however long it is |
| No waveform | See [The waveform file](#the-waveform-file) |
| A message you do not know | Look in [Troubleshooting](../TROUBLESHOOTING.md) |
