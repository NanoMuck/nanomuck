# Build a chip layout (ASIC flow)

A chip build turns your Verilog into a layout, the drawing that a factory works from (a GDSII file). NanoMuck starts **LibreLane**, which runs the
open tools one after the other: gates from the source, placement, clock tree, wires, then the checks of the result. NanoMuck records every step and
decides from the reports whether the build is [accepted](../RTL_TO_GDS.md#build-acceptance-fail-closed).

On this page: [before you start](#before-you-start), [check the timing first](#check-the-timing-before-layout), [build](#build), [watch it](#watch-a-build), [read the result](#read-the-result),
[too slow in one case](#accepted-and-still-too-slow-in-one-case), [if the build is not accepted](#if-the-build-is-not-accepted), [settings](#settings-that-matter-first), [a short test build](#a-short-test-build),
[the pipeline](#one-run-source-to-layout-the-rtl-to-gds-pipeline), [tools and kits](#tools-and-kits).

## Before you start

1. The simulation passes ([Simulate](SIMULATION.md)). A build repeats none of those tests. With [several tests](SIMULATION.md#several-tests) all of them have to pass:
   when one has failed, the question before the build names it. **Run RTL to GDS** runs all tests first, also when one fails, and starts the build only when none has failed.
   A project without a chip build says so where a build would stand. Press **Set up build** there and choose the process and
   the clock. In the search box (Ctrl+Shift+P) the same is called **Set up the chip build**.
2. The tools and the process kit are there. Open the panel **ASIC flow** (search with Ctrl+Shift+P for **ASIC flow**). At the top it says **Runtime ready**, or
   what is missing. **Runtime setup** installs the tools and the SKY130 kit ([what it installs](RUNTIME_SETUP.md)). **No answer from Linux** says that nothing
   is known yet: Linux may be busy. Wait a little, then search for **Ask the tools again**.
3. The clock period is right. It is in the same panel under **Physical constraints**, and in **Project settings**. A new chip part starts with the usual period
   of its process: 10 ns (100 MHz) for SKY130, 25 ns (40 MHz) for GF180MCU, 20 ns (50 MHz) for the two IHP processes. Below the field stands the same as a
   frequency, and a note when you ask for much more than is usual there. The note is a rule of thumb and stops nothing.
4. The design has timing rules, a file that ends in `.sdc`. If it has none, search for **Create timing constraints (SDC) from ports**. It writes a file from
   your ports: the clock, the [usual limits](#one-clock-in-two-places), and the times of inputs and outputs. The times are assumptions. Replace them with those of the
   parts your chip talks to. When your design has a second clock, the file has a prepared line `create_clock` for it: write its period there and take the `#` away.
   Without your own file the flow uses general values and the list of checks says so.
   A file that names ports which your design does not have was made for another design, for example for the starting project. **Problems** says so. The same command
   then writes a new file, and the old one goes to the trash of the project. A file that you wrote yourself goes there only when you say so. When a file that fits is in the
   project already, but not in its settings, the command uses it as it is. The message has **Undo**, which brings the old file and the old settings back.
   You can also fill in a table: **Project settings**, **Digital verification**, **Times outside the chip**. It has a row for each input and output, and
   **Use these times in the chip build** writes the file.

5. Nothing speaks against the build. NanoMuck looks before it starts and asks **one** question with all that it found, the most serious first: the newest simulation or
   the check of the code failed, a module, a package or an interface stands in two files with different text, another module uses the top of the design (then only a part of it would be built), the
   gates need more room than the chip has or leave most of a large chip empty, the analog circuit has another process, or the timing file names a gate of another process, for example after you changed the process, or leaves parts without a time. Below each point is a button that corrects
   it, for example **Use board as top**. It changes the settings and builds nothing: the message has **Undo**, and you start the build again yourself. **Start all the same** builds
   as it is. When the open point was a module in two files or another top module, the result says so. **Cancel** starts nothing. A simulation, a check of the code, **Check the timing** and **Run RTL to GDS** ask in the same way.
   Your answer counts for the next runs, too, until something of the point changes or NanoMuck is closed. A failed test, a failed check of the code, the timing file and a module at which the
   run stops are asked each time.
   Two things are refused before any question, and before a simulation: a chip without any room for gates (the edge alone needs about 12 x 22 µm in SKY130), and a clock that is no input
   of the design. The message has a button for the inputs that clock registers. When the source does not show them, because the clock goes through a gate or a macro first, it has a
   button for the inputs whose name looks like a clock, then for the others. A reset has none.

## Check the timing before layout

You do not need a whole build to see whether your logic fits into one clock period. Press **Check the timing** in the top bar when it offers it, in the panel
**ASIC flow**, or on the card **Timing paths** in **Characterization & signoff**. You can also search for **Check the timing before layout**. The build then runs only until the
gates are made and timed. A small design needs seconds, a large one minutes: a small CPU took 10 seconds, a large design about 7 minutes.
After the first check the card says how long the last one took. Then the slowest path opens, in one sentence, for every case.
When the newest check has no times, the page says so first. The times of an older check are folded below, with their date.
**Show the timing paths** (search) opens it again later.

What the answer is worth:

- It is an **estimate**. The wires are not in it yet, and they make the chip slower. A build also puts in stronger gates, and they make it faster. So the finished
  chip can come out on either side. That CPU was 6.9 ns too slow in its slowest case before the layout, and 2.9 ns after it.
- When it is too slow, the card says **where**: from which register to which one the slowest path goes, in the names of your source, through how many gates, and which
  signal drives very many inputs. A register that the tools made has no name there, and the card says so. Then it gives the clock that this path would fit, and one next step:
  build the chip, when the usual case keeps the clock or when signals with many inputs are the reason for every late path (the build puts amplifiers there), else a slower clock or a register in the middle of the path.
  With several clocks in the timing file the card names the clock of this path and its line. For a path from one clock to another it says so, because a slower clock may not help there.
  A pin of the chip has its clock from the timing file, and the file that NanoMuck writes times every pin from the first clock. When a path from one clock to another begins or ends at a pin
  and is too slow, the card names the lines with `set_input_delay` or `set_output_delay`, if it can find them. Write the clock of the pin there, and the right time for this clock: the time was
  worked out from the period of the first clock. An input that goes to registers of both clocks, above all a reset, belongs to no single one. It needs a synchronizer for the other clock in the design,
  and then a `set_false_path` line for this one crossing. The card gives the line. No clock is right either for an output that registers of both clocks drive. Let one register drive it
  in the design, and bring the signal of the other clock to it with a synchronizer.
- A build is judged by the usual cases (the *typical* ones when you did not choose others), and the card names the worst case beside them. So one check has two numbers.
- It says whether **the gates fit on the chip**. When they need more than three quarters of the room, or when more than nine tenths of a large chip stay empty, the card gives a size to try. A chip that is too small is
  in **Problems**, too, with a button that takes the size, and the question before a build says the same. The gates come from your earlier runs of the same design. When a build with this very size was accepted,
  or a run with it was routed without an error, nothing is said: there was room. Hard blocks keep their place, so no side is offered shorter than it is. After a change of this size alone you need no new check, and the paths of the check stay as they are.
  A run that went on into the layout ([stop after a step](#a-short-test-build)) is out of date then, because the layout depends on the size.
- **Time to spare is no promise.** Before the layout only some of the cases are timed (3 of 9 for SKY130), and none of them has wires. A chip with pads that had 1.6 ns to spare here
  was then built seven times with several settings. Two builds kept the clock in every case, five were 0.4 to 3.4 ns too slow in the worst one. So the line says how much there is to spare, in how many cases, and that the wires can take more.
- When you let a run go on past the routing ([stop after a step](#a-short-test-build)), the line gives the times with the real wires, in all cases: *After routing*. They count more than the estimate of the same run.
- It says which parts have **no time at all**. When a clock of the design is missing in the timing file, the line says *Needs review*, the name of this clock, how many registers have no
  clock, and the first names. No path to such a register was checked, however good the other times look, and a build is not accepted like this. Give every clock
  its own `create_clock` line: the message ends with it, ready to copy, and only you know the right period. **Problems** has a line for it too, and the button beside **Check the timing** goes to the place: **Create timing constraints** writes the file when there is none,
  **Open the constraints file** opens yours.
- It does **not replace the build**. It never counts as a chip, and its line in the Overview says *Finished* or *Needs review*, never *Passed*.
- The paths of a build stay where they are. A newer check stands beside them, and it comes first only when the design or the settings changed since that build.
- A **fastest path** that is too early is usual at this point. The clock wires come later, and the build repairs such paths then.

A flow without this step (the learning kit ASAP7) does not offer it.

## Build

Choose **Build chip** in the top bar when it offers it, or search for **Build ASIC**. The open file is saved first.

How long it takes depends on the design. The **Counter** example took 3 minutes 17 seconds on the developer's PC on 19 December 2026. A whole wafer.space die (the RISC-V
tutorial) took about 8½ hours on a laptop. A PC that goes to sleep pauses the build. You can go on editing: the build works on copies of the sources, made when it started.

**Several builds.** One chip build runs at a time, because two of them often need more memory than Linux has. The next one waits in line and starts by
itself. The panel says which build it waits for. **Start now** starts it beside the other one; **Take it out of the line** cancels it. A build that
waited takes your files as they are when it starts, with the settings from when you asked for it. The **RTL to GDS pipeline** page says that a run waits,
too, has **Start now**, and leaves the time in line out of the time the run took. Builds of an experiment and partial runs wait too.

## Watch a build

The **ASIC flow** panel shows the current step (for example *Step 43 · openroad-detailedrouting*), how long the build has run, and how long each stage took.

- **Inspect steps** lists every step, also while the build runs, with its files and the last lines of its log.
- After the last step NanoMuck checks the finished chip once more. That can take many minutes. The line **Now** says which check runs
  and for how long.
- **Stop** ends the build. Its finished steps are copied into the project first, which can take some minutes for a large chip. The panel says *Stopping* until then. The run is recorded as cancelled and keeps its log. When LibreLane had ended with an error already, the run stays *failed* and keeps its reasons.

A stopped build keeps its finished steps to look at, but there is no way to go on with it. The next one starts from the beginning.

**When the memory gets short.** Some steps need more memory than the PC gives Linux. Linux then puts the rest on the disk and everything in it gets
slow. When that is full too, the step ends and the build fails. NanoMuck looks every ten seconds. The panel and a message then say how much Linux uses,
in which step, and whether a setting of yours can be the reason. Nothing is stopped by itself: choose **Stop the build** or **Let it go on**. The
numbers are those of the whole Linux: another build or an open tool counts too. The log of the build keeps these lines. A build that waits in line shows the memory of the build that runs, with its name.

**When the timing has failed already.** The timing step comes long before the end of a build. When it finds a setup or hold
fault, NanoMuck says so within about ten seconds: the stage *Timing & power analysis* turns red, **Problems** has a row for
it, and a message offers **Stop now** and **Go on**. *Go on* lets the other checks finish, so that you see all faults of this layout at the end.
The **ASIC flow** panel keeps the sentence. *Stop now* saves the time. The finished steps are kept, but this build gives no verdict.
The stage stays red after the stop, and the row in **Problems** stays until you start the next build. When you change the files, it is only a note.

## Read the result

A build that ended is not yet a good build. Look at the first words in the panel and read the list below them:

- **Build accepted**: every check that can make the build fail passed.
- **Build completed**: the same, but a case that is only analysed missed the clock, or the limit for the slew or the capacitance. The line below says by how much and at how
  many pins. NanoMuck counts the build as accepted. Whether the chip may be used in that case is your decision.
- **Build not accepted**: a check failed or is missing.

Every line of the list is one check:

| Word | Meaning |
| --- | --- |
| passed | The report of the tool was read and it is fine |
| failed | The report shows a problem |
| missing | The check should be there and no report of it was found, for example because its step was switched off. This blocks the build like a failure |
| review | Nothing is broken, but a person should look at it |
| not performed | The build stopped before this check. Or, for a chip with its own pads: the seal ring or the metal fill is switched off in the chip settings. That does not block here, but a shuttle asks for it |

*advisory* behind a name means: the line is for your information and does not block the build.

Accepted means: the tools ended without an error, the final layout exists, and every required check recorded a pass: design rules (DRC), layout against circuit (LVS), two
independent layout files compared (XOR), the power grid, and the timing at the checked corners. A required check that did not run blocks it
([the complete list](../RTL_TO_GDS.md#build-acceptance-fail-closed)). **It is not the decision of a factory or shuttle.**

### Accepted, and still too slow in one case

Every path is timed in several cases: cold and hot, high and low voltage, fast and slow gates. A SKY130 build is judged by the typical ones. So a chip can be accepted
and still be too slow when it is hot. The panel then says **Build completed**. **All cases in one table** shows which cases can make a build fail
([how to read it](../characterization-and-signoff.md#all-cases-in-one-table)). The box **The chip is too slow in …** (3 of 9 cases, for example) stands in the panel **ASIC flow** and directly below the slowest path in **Timing paths**, and the Overview and the next step say it
too. It names the worst case, how much time is missing there, and three ways out:

1. **A slower clock.** The box says the period that this layout needs at least. The new build can need more. **Use 12.9 ns** (with the number of your chip) takes it, in every place where the clock is written
   ([one clock in two places](#one-clock-in-two-places)). **Open the clock** only goes to that place: the line in the file, or the field **Clock period** in the settings.
2. **Faster gates.** `SYNTH_STRATEGY` in the build settings: a **DELAY** choice makes the circuit faster and larger. The build for wafer.space does not take this setting, so the box leaves the point out there.
3. **A shorter path.** **Show slowest path** opens the report. Put a register into the middle of that path.

The number for the slower clock is worked out from this one layout. The next build places the gates again, and with more time the tools work less hard. A small CPU at 10 ns needed 12.9 ns by this
number. Built again with 13 ns it was still 2 ns too slow. So take a longer period than the number when a build takes long, and read the times of the new build too.

Then look at the chip: choose **Layout** in the Overview, the picture in this panel, or **Explore in KLayout**. In the viewer, **Metals only** shows the wires and **All** everything. Below the
list stand the numbers: **WNS** (the worst time reserve, negative means too slow), **Area**, **Cells** and **DRC** (design rule errors). **Build outputs** holds the files. To see
the gates that your Verilog became, choose **Latest gate schematic** in the menu button. It opens the gate list of the last build in the editor.
In a design with many gates, type a part of the name or the kind into **Find a gate** and start there. A drawing of the whole design takes very long then.

**Messages of the tools.** The chip tools print many lines, in good runs too. Open **Run review** and its view *events*: lines that this version knows from recorded builds stand in a group of
their own, each with the reason. Every other line is a normal warning that you should read. The group changes nothing in the list of checks.

**Results** keeps every build, and **vs previous** in [History](WORKSPACE.md#history-all-runs) compares two of them. An old build stays readable after you changed the design; it is then
marked **Out of date**.

## If the build is not accepted

The error and the list of checks then stand at the top of the panel, the open checks first. A build that LibreLane itself ended with an error keeps every check that did run, so you can repair
all of its faults before the next long build. It stays *not accepted*, also when you check it again.

1. Press **Open evidence**, in the panel or beside the finding in Problems. It opens the report at the line that shows the problem ([how it finds the line](OPEN_EVIDENCE.md)).
2. For design rule errors press **Show locations**: the list of places, each with a button that opens KLayout there.
3. Press the name of the step in the list to open its log and its files.
4. Repair the cause and build again.

| Problem | Try first |
| --- | --- |
| Setup timing failed (the clock is too fast) | A longer clock period, or a shorter path in the source. The report names the path |
| Hold timing failed | Usually the flow repairs this. Look at unusual values in the timing file |
| Routing did not finish, or many design rule errors | A larger die or a lower density, under **Key parameters** |
| A signal edge is too slow, or too much load | **Allow more inputs**, when the finding has this button ([why](../characterization-and-signoff.md#amplifiers-on-the-slowest-path)). A wire that is still far over its limit after the next build needs fewer inputs; look at **Improve design** |
| A step stopped with a message | Read the message, then [Troubleshooting](../TROUBLESHOOTING.md) |

Findings marked *review* can be [accepted with a reason](WORKSPACE.md#accepted-findings). Findings that block cannot.

**Check again** in the red box appears when a newer version of NanoMuck can judge an old build better. It reads the old reports again and runs no tool.

## One clock in two places

The clock period stands in the settings. When your project has a timing file (`.sdc`), it stands there too, in the line with `create_clock`:

- **The file** counts for the layout and for every timing check.
- **The settings** count for making the gates from your Verilog.

So both should say the same. When you save another period (**Apply constraints**, **Project settings**, the page of your round, or **Use … ns** beside a chip that is too slow), NanoMuck shows the
line as it is and as it will be. **Change both** writes the file and the settings. Text in that file that you have not saved yet is saved with it, and the question says so. **Undo** in the message
takes both back. The other times in the file, such as those of inputs and outputs, stay as they are. Check whether they still fit the new clock.
A comment beside the clock line is yours, so it stays as well. When it still names the old clock, the question says so, for example *The comment in line 2 still says 100 MHz. Change it by hand.*

NanoMuck changes only a plain number, for one clock. It leaves the line to you when the period is a variable or is worked out, when there are several clocks or one is made from another, and when the
file has conditions, loops or units of its own. Then it says where the line is and why, and **Open the file** goes there.

When the two differ all the same, **Problems** says so, with **Make the clocks equal**. A build asks before it starts. You can also press **Build as it is**: a faster clock for the gates can be
what you want.

Open the timing file to see above its text which clock the next build takes from it. The same place lists the usual limits: how slow an edge may be, how much one output may charge, how many inputs
one output may drive, the safety margin, what drives the inputs and what the outputs drive. Your file takes the place of the timing file of the tools, so a limit that is not in yours is gone. That is no
error. But the check is less strict then, and a result can look better than it is.
**Create timing constraints (SDC) from ports** and **Use these times in the chip build** write all of them for SKY130 and the two IHP processes, with the numbers of the process kit. A limit that you
have set under **Key parameters**, such as `MAX_FANOUT_CONSTRAINT`, is written with your number, because the file counts in place of that setting. When you change it later, change the file too. (The IHP kits name no limit for the edge and the charge.) For
GF180MCU they write the margin and the number of inputs, and a general value for the edge of the inputs and for the load. One thing differs: the file from the table has
a general value for the edge of the inputs in every process, in place of the gate that drives them. The timing file of a new project
has the same limits from the start. A project that you made before this version keeps its file as it is.

## Settings that matter first

All of them are in the **ASIC flow** panel. A change makes the last build out of date; it never starts one.

A change counts only when it is applied. When you start a build, a timing check or a chip experiment while a change is not applied, NanoMuck lists the changes
and asks: **Apply and build**, **Build without them** or **Go back**. For a timing check the buttons say *check*, for an experiment *start*. When a field has a
mistake, **Show the field** leads to it. Before the build of a single block NanoMuck asks only about **Build performance · CPU**: the other settings are those of
the whole chip.

- **Physical constraints:** **Clock period** and **Fixed die area** (the rectangle in micrometres). You can write a clock as a time or as a frequency (`40`, `40 ns`, `25 MHz`); the field shows what it understood. Without a fixed area the build chooses the size: about twice the area of the cells. That is right for most designs. A very small one, such as a counter, needs a size, for example 100 x 100 µm, because the power lines need that room. In a project for wafer.space or Tiny Tapeout the slot or the tile decides the size, so there is no number to type. Then **Apply constraints**. When the project has a
  timing file (`.sdc`), the layout takes the clock from there. The line below the field names the file and the line, and **Apply constraints** offers to change both
  ([one clock in two places](#one-clock-in-two-places)).
- **Key parameters:** the settings that people change most (density, timing repair, clock tree, routing layers, synthesis), each with its meaning, unit and default. Then **Apply parameters**. The
  values are checked against the installed LibreLane before the build. **All LibreLane variables…** opens the full list.
- **Cells the build may not use:** in **Project settings**, open **Digital ASIC build**, tick **Set: Advanced LibreLane variables**, then press **Leave out cells…** (or **Choose from a list…** beside
  `EXTRA_EXCLUDED_CELLS`). The list holds every cell of your project's library, with its area and a sentence on what it is. After a build it also shows the longest single
  step of each cell on the slowest paths and how often the cell is in the chip. When no build has got as far as the timing after its layout, the list says that the times are an early estimate. **Tick the weak gates** ticks the smallest NOR and AND-OR / OR-AND-invert gates with
  three or more transistors in a row: on a long wire they are the slowest. A pattern such as `*dly*` leaves out a whole group. A long step can also come from the wire
  or the load behind a cell, so build again and compare.
- **Build performance · CPU:** **Build thread limit**, **Parallel timing corners**, **Parallel DRC workers**, then **Save performance settings**. An empty field uses the default. When the project holds the new values, **Saved. Used from the next build on.** stands under the button. Fewer workers need less memory, which helps when a build
  stops because memory ran out ([how to choose](../BUILD_PERFORMANCE.md)).

To try several values and compare the results in one table, search for **Build experiments** ([Experiments](../EXPERIMENTS.md)).

## A short test build

To see the times only, [check the timing](#check-the-timing-before-layout). To see how the design fits on its area, unfold **Debug run (stop after a step)**, choose a step under **Stop after step**, for example `OpenROAD.Floorplan`, and press
**Build to step**. In **Inspect steps** the button **New build that stops after …** does the same for a step you look at. Such a run is marked *partial run*. It has no final layout and never counts as a
finished build.

To run one single step again, open **Inspect steps**, choose the step and look under **Debug manually**: three commands, each with **Copy** and **Run in terminal** (or **Terminal here**). They work in
the folder of that step and do not change the result of the build.

## One run, source to layout: the RTL to GDS pipeline

The panel **RTL to GDS pipeline** (search for **RTL to GDS pipeline**) puts the simulation and the build into one record you can reopen. Unfold **Run options**, leave *Simulate the RTL first* ticked and
press **Run RTL to GDS**. NanoMuck asks first, as before a build: one question with what it found for the simulation and for the build. *Stop after* is for a quick partial run. **Stop** ends it. Eleven stages follow: Sources & constraints, RTL simulation, Lint & clock-domain checks, Synthesis, Floorplan & power grid,
Placement, Clock tree, Routing, Timing & power analysis, Physical verification, GDSII & report.

* Each stage says whether it **passed**, **needs review** (it ran and something wants your attention, for example
  generic constraints), **failed**, is **running**, **waiting**, was **cancelled** (you stopped the run during it),
  **skipped** (the run was set to stop before it, or it is not part of this flow), **not reached** (an earlier stage failed or
  the run was cancelled) or **not run**. A run left running when the service stopped is **interrupted**: its outcome is
  unknown, never a pass.
* Open a stage to see its numbers, its checks with *what to try*, its steps, and the files that belong to it. A failed
  step shows LibreLane's own message.
* **Three outcomes are kept apart**: *Build checks* (NanoMuck's own acceptance of this run), *Target precheck*
  (the shuttle's own precheck, only when the project has a target) and *External fabrication acceptance* (only the
  foundry or shuttle operator can give it; you can record what they told you, and it stays marked self-reported).
* **View layout** draws the shapes of the run's actual GDS in the IDE, with the PDK's own layer names and colours. Use
  the layer list, scroll to zoom, drag to pan, `0` to fit. **Open in native KLayout** stays available for editing.
* The panel also lists the exact tool and PDK versions recorded with the run. Past runs are in the **Run** list of this
  panel and reopen after a restart; nothing is run again to show them.

Details and what was verified with real tools: [RTL_TO_GDS.md section 7](../RTL_TO_GDS.md#7-the-rtl-to-gdsii-pipeline-record-and-the-layout-viewer).

## Tools and kits

| Kit | How it gets on the PC |
| --- | --- |
| SKY130 (`sky130A`) | **Runtime setup** installs it with the tools |
| GF180MCU, IHP SG13G2 | Separate downloads: [process nodes](../PDKS.md#installing-gf180mcu-and-ihp-sg13g2) |
| IHP SG13CMOS5L, for the Tiny Tapeout shuttle TTIHP27a | It has its own LibreLane. The first build downloads both, which needs the internet and can take well over ten minutes ([details](../PDKS.md#ihp-sg13cmos5l-its-own-librelane)) |

The kits differ in what can be checked. What was tried with real tools on each one is in the table of [process nodes](../PDKS.md#what-works-on-each-node-by-domain). A build lists only the checks of
its own kit, and a check without a report is never shown as passed.

**On Windows** the service runs on Windows and starts the tools in the Linux environment `NanoMuck` (or `Wafersmith` or `SiliconBench`, its earlier names). The kits are in `/opt/siliconbench/pdks` there.

**On Linux** there is no package yet, and you bring your own tools: `librelane` must be on the `PATH` of
the service, and the PDK is looked for under `NANOMUCK_PDK_ROOT`, then `PDK_ROOT`, then `~/.ciel`. From the source code, `./scripts/dev.sh` (Linux) and `scripts/dev.ps1` (Windows) start the
service and the desktop window together. The installed app starts both by itself.

**What is run exactly.** The flow is LibreLane Classic with the chosen kit and cell library and a run folder of its own. The sources are copied into the folder of the run,
`.wafersmith/runs/<run id>/`, so later edits do not touch it. The stage comes from the name of the LibreLane step folder, not from words in the log. The complete command is in **Inspect steps**
under **Exact LibreLane command**, and all messages are in **Technical log** at the bottom of the panel.
