# Design suite

The **Design suite** holds what does not belong to one step of the work: which tools a project needs, a second simulator, timing without a chip build, the way from a digital
signal into a circuit simulation, sharing a project, and an optional AI helper.

**Open it:** search (Ctrl+Shift+P) for **Design suite**, or choose it under **Panels** in the menu button. Its first row has six pages: **Tools & workflow**, **Timing by hand**,
**GTKWave**, **Tool versions**, **Share / import** and **AI assistant**.

On this page: [tools and versions](#tools-combinations-and-versions), [two simulators](#compare-rtl-simulators), [share](#share-on-usb-or-with-a-colleague),
[digital signals in a circuit simulation](#from-a-digital-simulation-into-a-circuit-simulation), [timing alone](#standalone-timing), [GTKWave](#native-gtkwave),
[install a tool version](#install-a-tool-version), [AI helper](#optional-ai-helper), [what is not possible](#what-is-not-possible).

## Tools, combinations and versions

Most people never need this: without any choice NanoMuck uses the tools that **Runtime setup** installed. Use it when a project needs an extra tool or one exact version.

1. Press one of the combinations, for example **RTL combination** or **ANALOG combination**. It ticks the tools for that kind of work and stays marked, and
   the line *Chosen* names them. The tools that are not ticked are folded under **Other tools**. Change the ticks as you like.
   A tool without a tick in a saved combination is switched off: a run of this project that needs it does not start. To go back to no choice, take every tick away and save.
2. For each tool you can write a **Requested … version**. `auto` takes what is there. A number must appear in the version text of the tool.
   For a GF180MCU project leave Magic on `auto`: NanoMuck then takes the better Magic if it is there ([why](../PDKS.md)).
3. If a tool is in an unusual place, write its path under **Local … executable**. On Windows this is a path inside Linux, for example `/opt/tool-version/bin/verilator`, not a Windows `.exe`.
4. Press **Save toolchain**, then **Check saved toolchain**. *Not saved yet* stands there while your choices are not in the file. Each tool is listed with what is there. A tool in another version than you asked for
   has a button, for example **Use 5.020**: it sets the version back to `auto`, saves and checks again.

Such a check shows that a tool answers. It does not show that this combination works. The tests of your project do that.

Where it is saved: the wanted versions are in `nanomuck-suite.json` in the project and travel with it. The paths of this PC are in your own settings folder
(`%LOCALAPPDATA%/NanoMuck/tool-bindings/`) and never travel. They belong to the folder of the project, so a moved or copied project needs them again. Only enter programs that you trust:
NanoMuck starts them.

A changed tool choice makes older results **Out of date**. The windows of Magic, Xschem, KLayout, OpenROAD and GTKWave open the chosen program too. LibreLane brings its own versions of Yosys, OpenROAD
and the others; a choice here does not change those, and your own scripts do not follow it either.

| Tool | What NanoMuck does with it |
| --- | --- |
| Verilator | Simulation and lint |
| Icarus | Simulation, from this panel |
| Yosys | Formal checks, comparison with a reference, synthesis |
| ngspice, Xschem | Circuit simulation, drawings |
| Magic, Netgen, KLayout | Layout: rules, extraction, comparison, viewer |
| LibreLane, OpenROAD | Chip build, viewer of a build |
| CACE | Characterization with a data sheet |
| GTKWave | Viewer for recorded waveforms in a tab |
| OpenSTA | Timing without a chip build |
| RISC-V GCC, Python | Only looked for; your scripts use them |
| OpenLane (the old flow) | Only listed, not used |

## Compare RTL simulators

Press **Simulate with Icarus** or **Simulate with Verilator**. Each makes a run of its own, which **Run output** shows. The two do not understand every line of SystemVerilog the
same way, so a design that passes in both is on safer ground. When the test passes in one and fails in the other on the same files, the Overview and **Problems** say so. F5 uses Verilator.
Both buttons run the first test of the project once. In a project with [several tests](SIMULATION.md#several-tests) each further test can have Icarus as its own simulator: press **Change…** beside it in
**Run output**, and choose it behind **More**. F5 then runs this test in Icarus every time.

Icarus must be installed; [install a tool version](#install-a-tool-version) can do that.

## Share on USB or with a colleague

1. Save your work and stop native programs. Choose **Share project…** in the **File** menu. It opens the view **Share / import**.
2. The files that the project is known to need are ticked, with everything in the folder `mnt`. Open the line **… other project files are not in the ZIP** and tick what your scripts read besides, or press **Select all project
   files**. A warning names a needed file that is missing.
3. If the panel says that the project does not record its tool versions, press **Record them now**. The other person then sees which versions you used.
4. Look through the list for secrets and for files that you may not pass on. Tick that you did, then press **Create the ZIP**.
5. The answer comes directly under the button. Send the ZIP and its SHA-256: **Show in folder** opens the place of the ZIP, **Copy path** and **Copy** take the texts. Do not send the folder `.wafersmith`.

The ZIP never holds programs, process kits, paths of your PC, keys or old runs. At most 2000 files and 64 MiB fit in it.

**To open one:** choose **Open a shared project (ZIP)…** on the start screen or in the **File** menu, then the ZIP, a name for the new folder and the place for it. The ZIP is checked before
anything is written: damaged files, paths that lead out of the folder, links and names that Windows reserves are refused, an existing folder is never overwritten, and the new folder cannot stand inside another project. Nothing is run. Afterwards you see
which needed files were not in it. The SHA-256 shows that the ZIP arrived unchanged. It does not say who made it or whether its code is harmless, so the first run asks you
([Trusting a project](WORKSPACE.md#trusting-a-project)).

The list of needed files follows includes and file names in Verilog, SPICE and Xschem files. It does not read Tcl, Python, CMake or Magic cells inside cells; tick those yourself. More:
[Sharing a project](PROJECTS.md#sharing-a-project-with-another-person).

## From a digital simulation into a circuit simulation

A mixed project has Verilog and a circuit. The circuit simulator cannot run Verilog, so NanoMuck takes the edges of a recorded digital signal and writes them as a voltage source. It goes one
way only: the circuit cannot answer the digital part. There are two ways.

### The button RTL → SPICE

It is above the editor in a project that has both parts. It fills a marked place in the circuit file, so you can press it again after each change.

1. Put exactly one marked place into the circuit file. For one or more signals:

   ```
   * BEGIN AUTO SIGNALS b1_n=B1N b0_n=B0N low=0 high=1.8 edge=1n
   * END AUTO SIGNALS
   ```

   Left of `=` is the signal in the waveform, right the node in the circuit; 1 to 32 pairs are possible. `low` and `high` are the voltages, `edge` is the time of one edge. Each of these three stands there once.
   A bundle of wires drives one node for each wire: `code=TRIM` gives the nodes `TRIM_0`, `TRIM_1` and so on. `code[3]=TRIM3` takes one wire of it.
   The older form `* BEGIN AUTO PWM` … `* END AUTO PWM` takes the signal `pwm_out` to the node `PWM`. A 1 has the voltage of the chip there: 1.8 V with SKY130, 3.3 or 5 V with GF180MCU.
2. Run the digital simulation (choose **RTL** above the editor, press F5). It must pass and write a waveform.
3. Press **RTL → SPICE**. A message says how many edges were written. If the project has a circuit file for the layout too, both are filled.
4. Choose **Analog** and run SPICE.

| What you see | What to do |
| --- | --- |
| *Run the digital simulation first* | No digital simulation of this project has passed yet. One from an earlier day counts, too |
| *needs one marked AUTO PWM or AUTO SIGNALS block* | The message goes on with what is wrong. The file has no such place: the handoff below needs none, and into a test circuit of the layout you copy the lines from `* BEGIN AUTO` to `* END AUTO` of your circuit. It has more than one: keep one. The line `* END AUTO` is missing: write it below the block |
| *The last digital simulation is out of date* | The Verilog changed after the run. Simulate again |
| A message with a file and a signal | It says what does not fit: a value that is unknown (`x`), a name that the run does not have or that occurs twice, edges that are closer together than `edge`, or no or two marked places. Nothing was changed |

### Recorded signal handoff (digital → analog)

This writes a separate file instead, and your circuit gets one line. In **Tools & workflow** look for **Recorded digital → analog handoff** and press **Use a digital signal in an analog circuit…**. The command search (Ctrl+K) has it too, and a right click on a signal in the waveform of a simulation has **Use in an analog circuit…**: the signal is then filled in.

1. Choose the signal. The list has the signals of the newest digital simulation that passed. A bundle of up to 32 wires gives one source for each wire; add `[3]` to the name for one wire of it.
2. Look at the other fields. **Name in the circuit** is the node that the signal drives. **Voltage of a 1** comes from the project; it is empty when the process has more than one voltage. **Time of an edge** can be written as in
   SPICE, `1n` for example.
3. Press **Make the source**. The file is `.wafersmith/handoffs/<id>/signals.cir`; beside it, `handoff.json` records where it came from.
4. Press **Add the line**. It goes into the circuit file of the project, before `.end`: `.include ".wafersmith/handoffs/<id>/signals.cir"`. Take any other source on that node out. The new source is called `VSB_<node>`.
5. Run SPICE and look at the node in the curve.

**For both ways:** the edge *starts* at the time of the digital change. After the end of the recording the last value stays, so compare the end time of the circuit simulation with the length of the
waveform. A waveform file above 256 MB is refused, and so is a signal with more than 100,000 edges (the older form `AUTO PWM` takes more of them). Then record a shorter time.

## Standalone timing

Every chip build already checks the timing. The page **Timing by hand** is only for files from elsewhere.
This asks OpenSTA for the timing of gates you already have, without a chip build. Enter the **Gate netlist**, the **Top module**, the **Liberty files** of the cells, the **SDC constraints** and, if you have
one, the **SPEF parasitics**. A timing file is a program, so tick that you trust the inputs. Then press **Run standalone timing** and read the report in Results.

A run that succeeded can still show negative time reserve. Without SPEF the wires are not counted. OpenSTA must be installed for itself; the one inside OpenROAD is not used here.
For the timing of a finished chip build use **Timing paths** in [Characterization & signoff](../characterization-and-signoff.md#timing-paths).

## Native GTKWave

The viewer of NanoMuck reads `.vcd` files ([Waveforms](WAVEFORMS.md)). For `.fst` files, or if you prefer GTKWave, open the page **GTKWave**: enter the path of the file under **VCD or FST path** and press **Open native
GTKWave**. **Runtime setup** does not bring GTKWave: when it is missing, the answer beside the button says so, and **Install GTKWave…** leads to the page **Tool versions** ([its installation](#install-a-tool-version)). Unfold the hierarchy, choose signals and press *Append*. Close it with **Stop session**. Cross-probe does not work there.

## Install a tool version

On the page **Tool versions**, **Install an exact repository package version** installs one package from Ubuntu's own list: OpenSTA, Icarus, GTKWave, ngspice, Yosys, Verilator, KLayout or Magic. LibreLane and the kits come from **Runtime
setup** only.

1. Choose the tool and press **Find available versions — no changes**. If nothing is listed, Ubuntu does not offer it; install it yourself and enter its path on the page **Tools & workflow**.
2. Choose a version and press **Preview installation — no changes**. Read what would be added and changed.
3. Tick that you approve exactly this plan, then start it.

This changes the Linux environment for all projects, and there is no button to go back. So stop all runs first. Packages that would remove others are refused. Once Ubuntu's installer runs it cannot be
cancelled. Afterwards older results read **Out of date**, because a tool may have changed.

## Optional AI helper

**AI assistant** sends a question and chosen files to a language model **of your choice** and shows the answer. It is off until you use it. Nothing is sent before you tick the line above the button.

1. Enter the full address (it ends in `/chat/completions`), the **Model ID** and your key. Only this one kind of interface works, and a key fits only its own provider. A model on your own PC works without a key.
2. Tick at most 12 text files. None is ticked at the start. Look for secrets in them yourself.
3. Write your request, tick that you agree to send exactly this, and press **Ask AI — no tool execution**.

The answer is text that nobody checked. The helper cannot change files, run tools or judge a chip. Your provider charges you and has its own rules for your data. The key stays in the memory of the open panel only;
**Clear key** removes it.

**To take over a file from an answer:** under **Review → approve one file change** enter an existing file and the new text, then press **Prepare diff — no changes**. You see the differences. **Approve this exact file
change** writes it, **Reject proposal** does not. It is refused when the file changed meanwhile or a run is going, and it expires after 15 minutes. Project files, hidden files and pictures cannot be changed this way. The old text is
kept in `.wafersmith/ai-actions/`. Then simulate: an approved change is not a checked change.

## What is not possible

- A circuit and Verilog that answer each other during a simulation. Both ways above go from digital to analog.
- Several versions of one tool side by side, installed by NanoMuck. You can install them yourself and enter the path.
- A promise that a combination of versions works together.

What was tried with the real programs: GTKWave was installed and started from this panel's own installer code, and a handoff file drove an RC filter in ngspice. Standalone timing and a paid AI provider were tested with
stand-ins only.
