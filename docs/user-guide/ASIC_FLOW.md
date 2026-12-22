# Build a chip layout (ASIC flow)

A chip build turns your Verilog into a layout, the drawing that a factory works from (a GDSII file). NanoMuck starts **LibreLane**, which runs the
open tools one after the other: gates from the source, placement, clock tree, wires, then the checks of the result. NanoMuck records every step and
decides from the reports whether the build is [accepted](../RTL_TO_GDS.md#build-acceptance-fail-closed).

On this page: [before you start](#before-you-start), [build](#build), [watch it](#watch-a-build), [read the result](#read-the-result),
[if the build is not accepted](#if-the-build-is-not-accepted), [settings](#settings-that-matter-first), [a short test build](#a-short-test-build),
[the pipeline](#one-run-source-to-layout-the-rtl-to-gds-pipeline), [tools and kits](#tools-and-kits).

## Before you start

1. The simulation passes ([Simulate](SIMULATION.md)). A build repeats none of those tests.
2. The tools and the process kit are there. Open the panel **ASIC flow** (search with Ctrl+Shift+P for **ASIC flow**). At the top it says **Runtime ready**, or
   what is missing. **Runtime setup** installs the tools and the SKY130 kit ([what it installs](RUNTIME_SETUP.md)).
3. The clock period is right. It is in the same panel under **Physical constraints**, and in **Project settings**.
4. The design has timing rules, a file that ends in `.sdc`. If it has none, search for **Create timing constraints (SDC) from ports**. It writes a file from
   your ports: the clock, a margin of 5 %, at most 10 inputs per output, and the times of inputs and outputs. The times are assumptions. Replace them with those of the
   parts your chip talks to. Without your own file the flow uses general values and the list of checks says so.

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
- **Stop flow** ends the build. Its finished steps are copied into the project first, which can take some minutes for a large chip. The panel says *Stopping* until then. The run is recorded as cancelled and keeps its log.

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

A build that ended is not yet a good build. Look at **Build accepted** or **Build not accepted** in the panel and read the list below it. Every line is one check:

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

Then look at the chip: choose **Layout** in the Overview, the picture in this panel, or **Explore in KLayout**. In the viewer, **Metals only** shows the wires and **All** everything. Below the
list stand the numbers: **WNS** (the worst time reserve, negative means too slow), **Area**, **Cells** and **DRC** (design rule errors). **Build outputs** holds the files. To see
the gates that your Verilog became, choose **Latest gate schematic** in the menu button. It opens the gate list of the last build in the editor.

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
| A signal edge is too slow, or too much load | Let one output drive fewer inputs; look at **Improve design** |
| A step stopped with a message | Read the message, then [Troubleshooting](../TROUBLESHOOTING.md) |

Findings marked *review* can be [accepted with a reason](WORKSPACE.md#accepted-findings). Findings that block cannot.

**Re-check acceptance with the current rules** appears when a newer version of NanoMuck can judge an old build better. It reads the old reports again and runs no tool.

## Settings that matter first

All of them are in the **ASIC flow** panel. A change makes the last build out of date; it never starts one.

- **Physical constraints:** **Clock period** and **Fixed die area** (the rectangle in micrometres). Without a fixed area the flow chooses the size. In a project for wafer.space or Tiny Tapeout the slot or the tile decides the size, so there is no number to type. Then **Apply constraints**. If the period also stands
  in your `.sdc` file, change it there too.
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

You do not need the whole flow to see whether the design fits. Unfold **Debug run (stop after a step)**, choose a step under **Stop after step**, for example `OpenROAD.Floorplan`, and press
**Build to step**. In **Inspect steps** the button **New build that stops after …** does the same for a step you look at. Such a run is marked *partial run*. It has no final layout and never counts as a
finished build.

To run one single step again, open **Inspect steps**, choose the step and look under **Debug manually**: three commands, each with **Copy** and **Run in terminal** (or **Terminal here**). They work in
the folder of that step and do not change the result of the build.

## One run, source to layout: the RTL to GDS pipeline

The panel **RTL to GDS pipeline** (search for **RTL to GDS pipeline**) puts the simulation and the build into one record you can reopen. Unfold **Run options**, leave *Simulate the RTL first* ticked and
press **Run RTL to GDS**. *Stop after* is for a quick partial run. **Cancel run** ends it. Eleven stages follow: Sources & constraints, RTL simulation, Lint & clock-domain checks, Synthesis, Floorplan & power grid,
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
