# Release notes

## 0.6.0-beta.1 — December 2026

**Windows 11 x64 beta. The installer is UNSIGNED.** It replaces NanoMuck 0.5.0-rc.9 and older versions of NanoMuck, installs over them and keeps projects, builds, settings and the Linux environment.
Wafersmith (0.5.0-rc.4) and SiliconBench (0.5.0-rc.3 or older) are the same program under earlier names. They are not replaced: NanoMuck installs beside them.
**It is not an LTS release**: there is no support period. This note was written before the final installer was built.
A trial build was made before it, see below. What is checked on the final installer itself is recorded beside the release, not here.

This version repairs faults that waited since 0.5.0-rc.9, and it has new functions: a test made from the pins of your circuit, several tests in one project, a list of the lines that no test reached, another value for a parameter without a change in the source,
one button that tests an analog circuit hot, cold, slow and fast, a layout that starts from the drawing, transistors on the drawing sheet, a block diagram, a bus as a curve, and a table with the values of a CACE run. (CACE is the tool that measures a circuit against its data sheet.)
Many parts were tried with the real tools, others only with small test programs that answer in place of the real tool. The trial build was also unpacked from its installer and tried in its real window on one PC, with small projects.
The offered size of the chip and **Stop** at the end of a build were tried there with one small chip. The new form for memories and finished blocks was not tried in a real chip build. No clean PC and no outside tester has tried this version.

**Some results of 0.5.0-rc.9 were wrong or looked better than they were.** The next part says which. Please read it before you use an old result.

### Please run these again

The first six are the most important.

* **SKY130, corners `sf` and `fs`: the names were exchanged.** A corner is a case of the factory with slow or fast transistors. 0.5.0-rc.9 called `sf` "Slow n / fast p". On SKY130 it is "Fast n /
  slow p", and `fs` is "Slow n / fast p". The numbers stay where they are: a run of `sf` shows the values of `sf`. Only the words beside the short name were wrong. So a result of `sf` belongs to fast n
  and slow p, and a result of `fs` to slow n and fast p. Read again what you concluded from them. When you ran only one of the two because of its name, run the other one, too.
  GF180MCU had the right names (this was measured), and so had the IHP processes (this was only read in the files of their kits).
* **SKY130, Monte Carlo with `process` or `combined`: run it again.** Monte Carlo repeats a run with small random changes. With `process` nothing changed at all, and with `combined` a part of the
  changes was missing. So the circuit looked better than it is. Runs with `mismatch` and with tolerances are right. The new run can be refused, see "Analog circuits".
* **RC transient: run every one again,** in every process. This is the simulation of a layout with the resistance of its wires. 0.5.0-rc.9 and older versions used wrong capacitances for the wires, so
  the times were wrong. **C transient**, the simulation without this resistance, is not affected.
* **A chip build that you stopped during its last checks: build it again.** These are the checks after the last step of LibreLane, the tool that builds the chip: pad ring, metal fill, power-up,
  official precheck. The state of such a build is "cancelled", but its record can still say that it was accepted. That proves nothing.
* **A test with rules for random values in Verilator (one of the two simulators): it may have been shown as "Passed" without a reason.** Verilator leaves out every `constraint` block and the calls
  `constraint_mode` and `rand_mode`, so the random values could break your rules. Old runs of this kind change to **Needs review** by themselves. A run that printed very much (about 5000 lines) does
  not: run it again. Write the limits as the program says, then run the test again.
* **Block files of your own block:** when you did not set the direction of the pins by hand in Magic, an output could be taken for an input. Run **DRC + Extract + LVS**, use
  **Make block files (GDS, LEF, Verilog)** again, and build the chip that uses the block again.
* **A test in Verilator of a design with two `assign` lines for one signal** could pass although the two lines gave different values. NanoMuck names such lines now in **Problems**, before a run. Keep one of them and
  run the test again. It does not see two lines for a part of a signal, such as `assign y[0] = …`: look for these yourself, or run the test in Icarus Verilog, too.
* **A file can hold the text of another file.** This could happen in 0.5.0-rc.9 when you opened another file while Xschem or Magic was being stopped, or while a digital wave was being moved into an
  analog circuit. NanoMuck then asked about a change by another program. When you pressed **Keep my text** there, look into that file once.
* **A chip that you built after changing a value without applying it** was built with the old value, and nothing said so. An example is a clock on the page **ASIC flow** without
  **Apply constraints**. Look at the settings of that build. Build again when they are not what you wanted.
* **A circuit with a number such as `20k,5`** was calculated with 20k. Write `20.5k` and run it again.
* **CACE: two kinds of values were shown as passed but never compared.** A value with only a typical target: give it a minimum and a maximum in the data sheet, and do not write `fail: true` for the
  target. A limit with `fail: false`: take `fail: false` out. Then run CACE again.
* **Monte Carlo that "passed" without limits, or with samples that are all the same,** says nothing. Set limits, look whether something really varies, and run it again.
* **Monte Carlo in a project with a circuit file and a drawing** tested the circuit file. To test the drawing, take the netlist out of the settings of the analog simulation and run it again.
* **Slow wires:** a sentence such as "The repair solved it" could be wrong when something else got worse. When it was your last build, no new build is needed: press Ctrl+Shift+P, choose
  **Show the timing paths** and read the new sentence. For an older build it cannot be shown. This was read in the source and not tried.
* **A digital project that was green can now be not green.** 0.5.0-rc.9 looked only at the newest run. NanoMuck now also sees when Verilator and Icarus Verilog, the other simulator, gave different
  answers for the same files. Look at the run that failed, then run both again.
* **Results can read "Out of date" once after the update,** because more files are watched now. Run them again. Three changes are not noticed for old results: a file that was renamed or removed,
  an older copy put over a file, and a file moved in from another drive. When you did one of these, run the check again.

### Tests of your circuit

* **A new test bench, the file that tests your circuit, is made from the pins of your circuit.** Choose **Add files**, then Testbench. When the project has several circuits, choose the
  **Circuit to test**. The test has the pins, a clock, a reset, waves and a time limit. It fails until you write the first value that you expect. Before, the new file was an empty frame that checked
  nothing. This was tried in Verilator and in Icarus Verilog.
* **Look at each line with the word "guessed".** NanoMuck reads from your code whether the reset is active at 0 or at 1. When it is not certain, the test says "guessed". An input is
  also taken for a clock when the code waits for its edge, such as a data line in `always @(negedge rxd)`, and no word says so: look at each line that begins with `always #`, too.
* **When the pins cannot be read** (interfaces, arrays), you get the empty frame, and the window says why.
* **When your project uses no circuit with pins yet, the window names one that is not used,** also one that stands under the test files by mistake, and says how to move it. When the project uses
  another circuit already, it does not name the unused one: look whether the test is for the right circuit.
* **Rules for random values that Verilator leaves out are no success any more.** The run reads **Needs review**, with the file, the line and what to write instead. When your code switches this warning off
  (`lint_off CONSTRAINTIGN`), NanoMuck cannot see it either.
* **`covergroup` and `##1` get a hint** that says what to write instead. The Verilator of NanoMuck does not know them.
* **A project can have several tests,** up to 64. F5 runs all of them, one after the other, also when one fails. **Run output** has one line for each test: how it ended, how long it took and what it said.
  **Run failed tests again** runs only those. A chip build says before it starts when a test has failed. A new test file becomes a test of its own when you leave the tick
  **Run it as a test of its own** on. For a file that is there already, press Ctrl+Shift+P and choose **Add another test…**.
* **A test can have options and a random number.** Press Ctrl+Shift+P, choose **Change the test…** and open **More**. With several tests, **Change…** beside a test in **Run output** opens the same window. An option such as `+LEN=20` tells the test something when it runs. The random number can be the same
  each time, or a new one each time. After a failure the same number is taken again until the test passes. In Icarus Verilog the test has to read the number itself, and the result says so when it does not.
* **NanoMuck shows which lines no test ever used.** Tick **Measure which lines the test reaches** beside **Simulate**. The list leads to each line, and with several tests there is one list for all.
  It works with Verilator only. Reached does not mean tested: whether the result is right, your test has to compare.
* **The parameters of the top module have a form:** **Project settings**, **RTL inputs**. Write another value, for example 16 beside `WIDTH`, and the source stays as it is. Both simulators, the code
  check, **Check the timing** and the chip build use it, and the result says "With WIDTH 16." Your test has to hand the value on to the circuit. When it does not, the result reads **Needs review** and says
  which value was really tested. When NanoMuck cannot see the value, for example because the circuit stands in a `generate` block of the test, the result reads **Needs review**, too, and says that. The proof of the top module and the estimate of the gates cannot use the values yet: they do not start and say so.
  In a project for Tiny Tapeout, wafer.space or ORFS no run starts with such a value: write the value into the source there.

### Digital simulation and messages

* **A missing module is said before the run,** with a similar name ("Did you mean …?") or with the file that has it and a button **Use …**. This holds for a simulation, the code check, the timing
  check and a build. A proof finds it only while it runs.
* **When two files have a different text for one package or interface that the run uses,** NanoMuck now asks which one counts, as it did for modules before. Two files with the same text give this
  question only in Icarus Verilog.
* **About 30 common messages of Verilator and Icarus Verilog are said in plain words,** with what to do. The words of the tool stand behind "Details: the tool's own words". Repair the first error
  first: the others can follow from it.
* **One mistake is one entry.** A wrong width is no longer listed once for each place and each copy of a module.
* **Two `assign` lines for one signal are named before the run.** The run starts all the same, so read the warning: Verilator does not show this fault in the wave. An output that is set to `z` and
  read again in the same module gets a warning, too: declare it as `inout`.
* **A failed test says its own words,** for example "The simulation failed: got 4."
* **NanoMuck says when the two simulators do not agree.** "Simulate with Icarus Verilog" is now in the search of commands (Ctrl+Shift+P).
* **When your design has several clocks,** the next step is the clock and reset review, before the first build. A clock that is made inside the design is not counted.

### Proofs

* **A proof without an answer is not a failure any more.** It reads **Not decided** and says how many steps were checked. The next step of your project goes on.
* **A running proof shows its time and its step.** The files of a proof can be ticked in a list, and earlier proofs show their own result.

### Waves and block diagram

* **A bus can be drawn as a curve:** press `D`, or choose **Draw as** in the menu of the row. The height and the sign can be changed.
* **The filter finds blocks, too,** and the first view shows the pins of the tested circuit. Buttons can be reached in a low panel.
* **The hierarchy has a block diagram.** A double click goes into a block, Backspace goes back. Every branch of an `if` or `case` is drawn with its condition. It shows how blocks are connected,
  not what the code does between them. Of a large level it shows the 40 largest blocks.

### Chip builds

* **NanoMuck asks before a build when a changed value is not applied yet:** **Apply and build**, **Build without them** or **Go back**. It lists each change. The timing check and experiments ask, too.
* **A chip that is too small is named before the build,** after **Check the timing**, with a button for a size that should be enough, for example **Use 500×500 µm**. When a build fails because the
  gates do not fit, it says so with numbers and offers a size, too. These sizes are an estimate. One of them was tried in a real build, and the chip was accepted. For a chip with pads, for Tiny Tapeout
  and for wafer.space, NanoMuck does not check before the build whether the gates fit. For these and for a single block there is no such button. You set the size of a chip with pads in **Chip & pads**.
  The sentence "large enough for these pads" there is about the pads only, not about the gates.
* **Stop works during the last checks of a build.** Before, it could take up to an hour. A stopped build is never accepted. When it has a picture already, this says "Layout of a stopped build, not checked".
  This was tried with one small chip: it stopped after one second while the picture was drawn, and after up to 50 seconds while the files were being copied. It was not tried in a long build.
* **One word for ending a run: Stop.** When a run is older than a minute, a question says first what runs, and what is kept or lost. **Stop the experiment**
  and the **Stop** of one run in an experiment do not ask. The Inference lab still says **Cancel** and does not ask. The run is told to end as soon as you press.
* **Most runs that you start right after the start of the PC wait** until Windows answers, and say so. Stop ends the waiting. **Check the timing** waits without a line in the list. The terminal,
  Magic and KLayout do not wait: open them again. This was not tried on a PC that really does not answer.
* **A build that ends before its first step says at the right place why.** A mistake in the pad plan stands at the pads and no longer at the code check. When the memory was full, your code is not
  blamed.
* **A timing check is called a timing check** in most places, and no longer an incomplete build.
* **A new chip size does not make the timing check old.** The check does not read the size.

### Slow wires and timing

* **The timing card names the slowest path** with the names of your design, and says what to do: build, take a slower clock, or put a register in the middle.
* **A missing clock is named,** with what to do. When your project has a timing file, you get the line to copy: write the right period of this clock into it. When NanoMuck made this file, the
  line often stands in it already, behind a `#`: write the period there and take the `#` away. When the project has no timing file, the message names the command that makes one. In a chip with pads the
  message does not name the clock. A reset is no longer offered as the clock. With several clocks, the card says which one is slow. This was not tried with a real chip
  with two clocks.
* **Advice for slow wires has a number,** for example **Try a repair margin of 20**, and says that it can help or harm. A slow wire is a wire whose signal changes too slowly. The repair margin says how
  much stricter the tools repair than the limit asks.
* **Allow more inputs comes first in two cases, on SKY130 only.** In both, the tools had to share signals with extra gates. Either at least half of the slow wires hang on these gates, or the chip is also too
  slow and two or more of these gates stand on its slowest path. This advice rests on a few small chips. When your timing file sets the limit, the button is **Open the timing file**.
* **The comparison with the build before also says what got worse.** A finding about slow wires names two limits: the one that your build asks for, and the one of the gates.
* **wafer.space:** the page offers the repair for slow wires before the first build (**Switch it on for this project**). Nothing is switched on by itself.

### Analog circuits

* **NMOS and PMOS can be drawn on the sheet,** with width, length and fingers, for SKY130 and GF180MCU. For other processes the buttons are grey and say why.
* **A sheet with transistors of another process says which process it needs,** and which setting to change.
* **A field "Temperature"** stands in Analysis settings, from -100 to 250 °C. Run SPICE and Monte Carlo use it. The simulations after the layout and CACE do not.
* **A limit can be the frequency of a curve,** for example of an oscillator. Let the run hold at least five equal periods, up to its end.
* **New: Test hot, cold, slow, fast.** One button runs your circuit with its limits in every corner, at three temperatures and at three supply voltages, one after the other, for example 45 runs. A table
  shows the lowest, typical and highest value of each limit and names the worst case. The test needs at least one limit. Find it with Ctrl+Shift+P and *hot*. This takes time: a small SKY130 circuit needed about 20 seconds for each case on
  our PC. Other sources than the chosen supply stay as they are.
* **Common SPICE faults have a place and a next step:** a wire that hangs in the air, an unknown transistor model, and a 5 V transistor at a supply that is too low for it.
* **Run SPICE no longer asks which circuit you mean** when the test sheet already holds your drawing.
* **RTL → SPICE can be used again after the project was opened again,** when a simulation had passed.
* **Monte Carlo on SKY130 with `process` or `combined` now really varies.** It works only at the corner Typical (tt) and only for some transistor sizes, for example width of one finger 1, 3, 5 or 7 µm
  with length 0.5 or 1 µm, and for most 1.8 V transistors also length 0.15 µm. When a size is not there, the run stops and the message names the transistor. Take `mismatch` or the five corners then.
* **Monte Carlo is honest and faster.** Without limits it says "measured" and not "passed". It names the circuit that it tests and can test a drawing. Six samples with two SKY130 transistors took
  104 seconds and not 275.
* **A long digital wave can be the source of an analog circuit,** up to 256 MB. Before, the limit was 16 MB.

### CACE

* **A table shows each value of the data sheet** with its limit, the lowest, typical and highest value, and the worst case. Press a value to see its cases. The table was tried only with the files of
  earlier runs, not with a new run of CACE. A run from before this version has no table: run CACE again.
* **"Not checked" in the table means that CACE did not compare the value.** The run as a whole can still say "Passed" then, so read the table.
* **A run that misses a limit keeps all its files** and names the value, the limit and the case.
* **CACE now also reads a drawing with new SKY130 transistors.** Before, it stopped there.
* **Several cases run at the same time,** eight at most. The log says what limits the number.

### Layout

* **New: Start the layout from the drawing.** While the layout is empty, this button lets Magic make the parts of your drawing in their size, in rows with room between them. What Magic cannot make, for
  example a source, is named. Your part is to move the parts to their place and to draw all wires. It never writes over a layout that has something in it. It was tried with the real Magic for SKY130 and
  GF180MCU, not for the IHP processes.
* **What this start needs:** a layout file and a drawing under **Analog layout & extraction** in Project settings, and pins in the drawing.
* **What is normal after this start:** a check says that layout and drawing do not match, because the wires are still missing. Some parts also have small faults of the design rules. Repair them while
  you draw the wires.
* **The layout check can compare with the drawing itself.** You no longer have to export a netlist file, and the layout settings fill themselves in from the project.
* **When a layout is not compared with the circuit yet, the next step says so.**
* **Two different parts must not have the same name.** Magic then gives one of them another name, such as `quarter__0`, and the comparison with the drawing can fail. Give one of the two its own name in
  Magic. **Start the layout from the drawing** looks for such names and tells you both, but it does not see every case. It says nothing when two of your finished layouts each use a different part
  with the same name, when the other part lies in a folder of the Linux part, such as `/home/me/cells`, or when the file of the other part is missing. It cannot look into a folder that begins with `~` or `$`. Old layouts can have this fault, too.
* **When a part lies outside the project, the check stops and names the part.** Put that folder into the project. When the project has a file of the same name, the check names it and asks whether it is
  the right one: it is only taken when both are the same drawing. When the layout names the part with its whole path, the check goes on and reads the part there, but NanoMuck does not see when that file
  changes.
* **A passed check no longer counts when it is not certain any more which file a part comes from.** Then run it again.
* **An empty layout, or one with only metal,** says that there is nothing to compare yet, and leads to Magic. Place the parts first.

### Pads, memories and finished blocks

* **Memories and finished blocks have a form** in Project settings. Before, you had to type text in a special form (JSON).
* **A pad plan that was made for another circuit says so,** with **Make a new plan for …** and **Take this plan over**. **Remove chip plan** is there, too. **Put it back** brings the plan
  back, but only until you close the page or begin a new plan.
* **The wafer.space page shows which part of your chip reads each input pad.** A finished block that you typed there no longer disappears.

### Your project, your files and the window

* **A file that a run does not read no longer makes most results out of date.** Before, a new timing file could make a proof out of date. A sign-off still looks at every file.
* **A project inside another project is refused,** and the message names a way out. **Import RTL / FPGA → ASIC** can still take a folder that has a project below it.
  Copy your Verilog files into a new folder first, without the other project, and import that folder.
* **What you type while a save is running stays,** except in the process forms (micro and nano): wait there until it is saved. Renaming or deleting a file with unsaved text is one question now. A file
  that was renamed outside can be opened under its new name.
* **NanoMuck no longer says that a file was changed outside** when you saved it in its own Xschem or Magic.
* **Project settings can be closed as soon as "Settings saved." is there.** A new row that is not complete yet is not red at once, and a new chip part takes the process of your project.
  They also close again when **Build experiments** was open before. Before, they could stay on the screen, and neither Escape nor **Close** helped.
* **Red messages cover a button only in a very full window now,** and they go when their cause is gone. An empty list of findings says why it is empty.
* **"Check the code" starts the check.** Before, it only opened the page.
* **Moving a file to the trash asks once** and says that you can bring it back.

### Setup of the Linux part

* **Opening and saving a file no longer wait for Linux.** When the Linux tools answered slowly, for example on a busy PC, their questions could hold up everything else in the window for half a minute.
* **A tool that answers too late is no longer called missing.** NanoMuck asks again a few times. Then it says that the tool gave no answer and that Linux may be busy, and offers **Ask again**. Nothing has
  to be installed then. This was tested with small test programs, not with a Linux that really hangs.
* **The setup shows its steps** with Done, Running or Waiting, and when it last gave a sign. NanoMuck tells you when the setup has ended, also when you closed its window.
* **The drive of Windows is checked, too,** also when the Linux part goes to another drive. It needs about 5 GB free, or 2 GB when WSL (the part of Windows that runs Linux) is there already. The Linux
  part needs at least 20 GB more, better 40 GB. The setup of a customer stopped because the drive of Windows was full. When the Linux part is installed already, this check stops nothing.
* **Everything that you have to do before Resume setup stands in one list.** A folder that cannot be used is said, with a free one beside it. Nothing is deleted.
* **This new display was not seen on a fresh PC.** It was tested only with small test programs, not with a real installation. When it says something that does not fit, tell us what stood there.

### After you install it

* **Automatic updates are inside but switched off.** This version looks for nothing. They were never tried with a real update, and neither was the way back after a failed one. You install the next
  version by hand.
* **Way back:** 0.5.0-rc.9 refuses a project that uses the temperature field, a frequency limit, a Monte Carlo run of a drawing without a circuit file, several tests, a test that is set to Icarus Verilog,
  options or a random number of a test, or values for the parameters of the top module. It names the place: take the setting out there. Better, keep a copy of your project from before the update. The sign-off page of 0.5.0-rc.9 does not count runs of this version.
* **Way back and layouts:** 0.5.0-rc.9 cannot compare a layout with a drawing. It opens such a project, but its layout check needs a netlist file: export one and choose it in the layout settings.
  This was read in the source and not tried.

### What is still open

* **Some known limits of 0.5.0-rc.9 are still there.** For example: a new timing file for GF180MCU has no limit for slow edges and load, and **Check the timing** is not there for ASAP7. Read the known limits
  in the notes of 0.5.0-rc.9, too. Not each of them was looked at again.

Chips and digital:

* **"Simulate with Icarus Verilog" runs only the first of several tests.** Every test but the first one can always run in Icarus: set it in the window of this test,
  behind **More**. The first test does not have this choice.
* **The build reads less of the newer SystemVerilog than the simulator does.** A line with `inside`, for example, can pass the simulation and stop the build. Write it in the older way.
* **A line behind `return`, `break` or `disable` counts as reached together with its block,** also when it was skipped. A block that the code can leave early can read "not known".
* **A stopped build cannot go on.** The next build starts from the beginning. Stop a long build only when you have to.
* **A chip build begins late on a busy PC.** It asks Linux about 20 small questions first, one after the other. On our PC this took about half a minute, and up to three minutes when the PC was busy. The
  window says that it waits for Linux.
* **The size of a chip is advice.** One recorded build failed when the gates used only 61 % of the room, because the tools add gates. Take a larger size when a build says that it is too full.
* **A larger repair margin can make slow wires worse.** Change one value and build. Then press Ctrl+Shift+P, choose **Show the timing paths** and read the comparison with the build before.
* **A finished memory of the process works only in a wafer.space chip on GF180MCU,** and so does a block that has only layout files.
* **The block diagram can be wrong in rare ways of writing Verilog:** it misses an arrow, or it overlooks that the code drives a wire, too.
* **Proofs still use the solver that is built into Yosys,** not SymbiYosys. For large open-source projects the import can still propose a wrong list of files: compare it with the documents of that
  project.

Analog and layout:

* **There is no table of the voltages at rest (`.op`) and no sweep of a parameter.** The guide shows a way with the DC transfer sweep.
* **Test hot, cold, slow, fast changes only the transistors in a corner:** resistors and capacitors of the process stay typical. The simulations after the layout do not have this test.
* **CACE still makes a folder `gds` in your project.** Run output names it.
* **A transistor turned by 90 degrees, and transistors of processes other than SKY130 and GF180MCU,** can only be changed in Xschem.
* **Of the IHP processes, only the chips for Tiny Tapeout (SG13CMOS5L) were built with the real tools for this version.** No chip was built on IHP SG13G2, and no circuits and layouts of either process
  were tried again.

Window, Linux and setup:

* **Linux can still stop answering.** The cause is not known. NanoMuck asks again by itself, also a tool. When nothing goes on for some minutes, press **Stop**, and close the
  terminal and every Linux tool with a window of its own (Xschem, Magic, KLayout, GTKWave). Then open **Setup and health**, press **Health**, go to **Restart the Linux environment** and press **Restart the environment**. When this button is grey, the text beside it
  says what is still open. Else you see first what it stops: press **Run it** to start it. The entry is there when no tool answers.
* **A panel can open behind an enlarged panel.** Press Escape first.
* **The setup shows no time that is left and no size of the download.** It loads several gigabytes. Use a connection without a data limit, and switch off sleep.
* **The help has no pictures and opens over the window.** There is no button yet that makes an Inference lab. The list of materials is short, and the masks of a process are not taken from the mask
  set.
* **A shared project can ask for fixed tool versions only when your PC has one of the sets that NanoMuck knows by name.** Each run still keeps its own versions.
* **The installer is not signed,** so Windows warns before it starts. When Smart App Control or a rule of your school or company blocks it, do not switch the protection off: this version cannot be
  used on that PC.
* **Not tried at all:** a second screen with another text size, printing, and a chip that came back from a factory.

## 0.5.0-rc.9 — 24 December 2026

**Windows 11 x64 release candidate. The installer is UNSIGNED.** It replaces 0.5.0-rc.8 and older versions, installs over them and keeps projects, builds, settings and the Linux environment.
**It is not an LTS release**: there is no support period, and no clean PC and no outside tester has tried this version. This note was written before the installer was built. What is checked on the
installer itself is recorded beside the release, not here.

A customer built a small CPU of their own with 0.5.0-rc.8, from the first file to a finished layout, and reported 22 points. This version works through them. Most are repaired, some only in part: what
is still missing stands at the end.
After that, six projects were made by hand in the window with the mistakes of a beginner. They showed 76 more faults. The 30 that said something false, lost work, hung or filled the disk are what this version
repairs of them; the others wait for 0.6.0.
Some results of 0.5.0-rc.8 looked better than they were. So a design that did not change can get another answer now.

**Please run your proofs again.** In 0.5.0-rc.8 a proof could say "Proven" although a rule of the design was broken. See "Proofs" below.

### Results that say what was really checked

* **The clock check of a chip build can now say "review" where 0.5.0-rc.8 said "passed".** It did not look at memories. A memory that is written with one clock and read with another is named now, and so
  is what the check cannot read, such as a latch. It also names a reset that comes from another clock or is made by logic, and an output that shows the first of two registers.
  Several bits that cross together have to be looked at as well. A review can be accepted with a reason.
* **It can also say "failed", and then the build is not accepted.** An example is a value that goes straight into a memory that works with another clock. 0.5.0-rc.8 did not see it.
* **Some right designs are no longer refused.** Two registers in a row, the usual way for one bit from clock to clock, are now also known when they are written as a shift register or with a reset in
  step with their clock. 0.5.0-rc.8 failed these.
* **"Accepted" is now "Build completed. Enforced checks passed."** when a chip missed its clock, or a limit for slow edges or load, in a case that is only analysed, for example hot and slow. The numbers
  that were missed stand beside it, and the lists of runs say **Completed**. Such a build counts as accepted as before, only the words are new.
* **A test that ends with `$stop` fails in Icarus, too.** Icarus counted it as passed before. Write `$finish` at the end of a test.
* **A test that prints FAIL or ERROR is red,** also when the simulator itself ended without an error. **Simulate, then build** stops there. With Icarus, `$error` and a failed `assert` count as well.
* **A test that does not say whether it passed is no longer green.** It compares nothing, or prints neither PASS nor FAIL. NanoMuck says what to add. The tests of the examples ASAP7 counter and chip padframe are
  of this kind.
* **Two files with the same module:** the run names the file that it took and is **Needs review**, not passed.
* **When the top module is only a part of your design,** NanoMuck says so and names what is not in the result. It no longer advises you to remove the rest.
* **A mixed project** is not called done by its digital test alone. A failed or unchecked SPICE run counts, too.
* **SPICE with a fast signal:** a run that would show more than about a million periods does not start and names better times. A curve that stepped over a fast sine is red. 0.5.0-rc.8 showed it as green.
* **The clock and reset review names registers without a reset** when the other registers have one.

### Proofs

* **"Proven" is said only when every part of the design is of a kind that is known to be safe.** Otherwise the result is **Not checked**, with the line, the reason and what you can change.
* 0.5.0-rc.8 could say "Proven" wrongly, for example with more than one clock, with two lines that set one signal, with `=` and `<=` mixed, with a signal missing behind `@`, with a short reset pulse, with delays, or
  with a data file that sets a word twice.
* **More than one clock is found by itself,** and the result names the clocks. A step is one clock edge now. With more than one clock it was only about half of one before: if a proof takes too long, enter
  half of the old number.
* **Memories with start values can be proven.** Before, such a design ended as "Not checked".
* **A rule whose case never came up is named.** "Proven for 12 steps" does not say anything about a rule that waits for something later.
* Some proofs take longer than before, because more is looked at.

### Before a run starts

* **One question when something is open,** for example a failed test, a wrong top module, a chip that is too small, or a timing file of another design. Each point has a button that corrects it, with
  Undo. You can start all the same.
* **A chip without room for any gate is refused at once,** with a size that works. 0.5.0-rc.8 stopped after a minute with a message of the tool.
* **Two quick presses start one build,** not two.
* **An old timing file of another design** no longer blocks **Create timing constraints**. It goes to the trash of the project.
* **After a change of the process** a timing file that still names a gate of the old process is noticed before the start, and one press writes a new one. In 0.5.0-rc.8 every build failed then without a reason.
* **Run RTL to GDS** says before its first step that a chip is too small or that the clock name is wrong.
* **A wrong top module is said at once,** with the modules that your files have. One press takes one that fits. **Project settings** lists the modules below the field, for a test bench the tests first.
* **A module may have another name than its file.** The lint no longer counts this as a warning.
* **A missing data file stops the run before it starts,** with the line that reads it. This holds for a fixed name behind `$readmemh`, `$readmemb` or `` `include ``.
* **A data file beside its source, or in the project folder, needs no entry in the settings.** The log says that it is used.
* **Closing the window while a run is still starting asks first,** as it does for a run that is going. Before, the window closed without a word.

### Problems and messages

* **`$stop` is explained:** at the end of a test, write `$finish`. Behind a check it means that this check failed.
* **A missing operator is named** with the two parts between which it is missing.
* **One mistake is one row,** also when the simulation and the lint both find it. After a change of the file its rows read **Out of date** until the lint has read the new file.
* **"Needs review" is only for what a person has to decide.** Other findings say what they are: Failed, Warning, Not checked. The lint says **Warnings**, an analog run **Limits not met**.
* **A loop in the logic** is a list of steps, and each step opens its line.

### Tables in place of JSON

* **Times outside the chip** has a row for each input and output. One press fills all inputs, another one all outputs. **Use these times in the chip build** writes the timing file. A file that you wrote
  is replaced only after a question, and goes to the trash of the project.
* **Clock of each input** has a list to choose from, and one press gives all inputs the same clock.
* **`data[*]` is understood** as the whole port `data`. For a single bit the window says what to type.
* **A new chip part starts with the usual clock of its process,** 10 ns for SKY130, and no longer with 1 ns. A very fast clock gets a note.
* **The chip settings show their usual values** and say which of them a first build does not need. The size of the chip is a width and a height.

### Is the chip fast enough?

* **Check the timing** makes the gates, times them and stops. For the small CPU the tools needed about 10 seconds. It is an estimate, stands on a line of its own and never counts as a chip.
* **The button at the top names the next step,** from your first file to the finished chip: check the code, set up a test, run it, set up the chip build, check the timing, build.
* **All cases in one table:** hot and cold, high and low voltage. The table says where a miss makes the build fail and where it is only a finding.
* **A chip that is too slow gets three ways out:** a slower clock with its number, faster gates, or a shorter path.
* **Wires in place of pins:** **Show the wires** names the few wires behind many findings, what drives them, and which are new since the build before. A repair that was on and did not help
  is not recommended again.
* **Amplifiers on the slowest path:** when they are there because one signal may drive few inputs only, NanoMuck says so and offers **Allow more inputs**. When the limit
  stands in your timing file, the button opens that file. It is a try and no promise.
* **The clock stands in the settings and in the timing file.** When you change it, NanoMuck shows both lines and changes them together. A build asks when the two differ.
* **An open timing file** says above its text which clock counts and which usual limits it has. The files that NanoMuck writes for SKY130 and IHP now have
  the limits that the process kit names.

### Your project and your files

* **A damaged project file can be corrected in the window.** You see its text with the wrong line, or go back to the last good settings. The damaged file stays.
* **The start page no longer covers an open project** after its last file is closed or goes to the trash.
* **When another program changed the open file,** NanoMuck says so, and Undo cannot bring the older text back over it.
* **A simulation stops before it fills the disk,** shows how much it has written, and keeps its waveform when you stop it.
* **A clock can be typed as 40 ns or as 25 MHz.** The field shows what it understood.
* **The gate view of a very large chip no longer freezes,** and you can search for a gate.
* **The window opens your last project at once,** without waiting for Linux.
* **NanoMuck waits less often for Linux in vain.** Now and then Linux gave no answer when NanoMuck opened shortly after nothing had used it,
  and closing NanoMuck did not help. Why is not known. Now one small question goes first; when it stays without an answer, it is ended and asked again. Open questions end together with NanoMuck.
  If it still waits for more than two minutes, close NanoMuck and open it again. When it asks about a build that is starting, choose **Stop the build and close**: this works without an answer from Linux,
  within about a minute.

### Chips with pads

* **Pads that would overlap at a corner of the chip are said before the build,** with a size that is large enough. 0.5.0-rc.8 called such a plan valid, and the build stopped at the pads.
* **Two sizes to choose from:** **Fit die to pads** and **Spread pads evenly**. Any other size can be typed and is checked at once.
* **Make a timing file for the pads** writes your timing file again with the names of the pads. You read it first, and the old file stays.
* **Show in the layout** also finds one bit of a signal, such as `count[2]`.

### After you install it

* **Make the clock and reset review again.** An old report that could not read a memory says so itself. A finished build keeps its old answer: when your design has two clocks and a memory, build it again.
* **Results can be out of date once,** when the code reads a data file that was not on the project's list.
* **A build can be refused that 0.5.0-rc.8 would have started:** a data file is missing, or two pads stand too close.
* **A comparison of several clock periods is refused** when the timing file sets the clock as a number. Every build would have had the same clock.
* **Way back:** the form of the project file did not change, so 0.5.0-rc.8 can open the projects of this version. It wants each
  data file on the project's list again. This was read in the source and not tried.
* **Way back and proofs:** 0.5.0-rc.8 leaves out the entry of a proof run that has one of the new endings. The run's files stay. This was read in the source and not tried.

### Not in this version, planned for 0.6.0

* **Automatic updates.** This version cannot look for updates. You install the next one by hand.
* **SymbiYosys.** Proofs still use the solver that is built into Yosys.
* **Import of large open-source projects.** The window can propose a wrong or incomplete list of files for them.

### Known limits

* The installer is not signed, so Windows asks before it starts.
* **Tried with the real tools:** a customer's CPU with 40 pads on SKY130 was built completely with the program of this version while its last repairs were still being made, and all enforced checks passed. Builds
  for GF180MCU and IHP SG13G2 were not tried again with this version.
* The number for a slower clock is worked out from one layout. The next build places the gates again, so read its times, too.
* **Check the timing** is not there for ASAP7. It was not tried for Tiny Tapeout and wafer.space.
* The clock check does not prove that a FIFO is right. It knows Gray code only when it is written as `n ^ (n >> 1)`.
* The button that fills in a clock does not know whether an input is a push button. You have to choose there.
* A single bit of a port cannot have times of its own. A second clock needs its line in the timing file written by hand.
* A data file whose name is put together while the code runs is missed only after the run.
* A proof does not look at a branch that only an unknown value (x) can reach, and a few rare right designs end as "Not checked" or "Rule broken". The guide lists them. A proof does not replace a simulation.
* For a loop the tool shows one example of the way. Several signals of one loop are still several rows.
* The places of finished blocks on a chip are still typed as text. The Inference lab still uses the word "Accepted".
* New timing files for GF180MCU have the safety margin and the limit for inputs, and no limit for slow edges and load.

## 0.5.0-rc.8 — 23 December 2026

**Windows 11 x64 release candidate. The installer is UNSIGNED.** It replaces 0.5.0-rc.7 and older versions, installs over them and keeps projects, builds, settings and the Linux environment.
**It is not an LTS release**: there is no support period, and no clean PC and no outside tester has tried it. This note was written before the installer was built. What is checked on the
installer itself is recorded beside the release, not here.

This version repairs small and middle faults of the window that were still on the list: about 70 steps since 0.5.0-rc.7. About nine out of ten of the about 500 places on the list are repaired now.

### The service can no longer be cut off

* **One connection that broke off at a bad moment could shut the door of the service on Windows.** The program went on, but the window said that the service was offline, and only a restart helped.
  Now the service waits for the next connection. This was tried with about 2500 broken connections.

### New names in Project settings

* **The settings have plain names.** The tick that was called **Override pdk** is now called **Set: Process**, **Override dieArea** is **Set: Size of the chip**, and so on. The old name stands small beside the new one, and the project files did not change.
* The window is called **Project settings** everywhere, no longer Project build settings.
* A wrong value is explained in words, at its field. The parts that a project uses stand first.

### Starting and learning

* **The start page** shows a beginner first what a beginner needs.
* **The lessons** ask only for what the window can see, name the button that helps, and give an answer to compare with at the end.
* **The gate course** is called **First gates from NAND**. It says a mistake in a circuit in plain words, numbers its lines and keeps the answer back until you have made your prediction.
* **The help reader** finds words on a page, has a list of the chapters and of all pages, and begins each page with what you can do.
* **Process nodes** first answers the question which one to take.

### Curves

* **Clearer lines and numbers:** the time axis shows its first and last number, a signal keeps its colour, bits stand under their bus.
* **Values with 0x, 0b or a name** are found in every row. One click finds a signal in the source when **Cross-probe** is on.
* **A saved view** fits the same test when another simulator made it.

### Builds and chips

* **A build says which check runs after its last step,** and for how long.
* **The hand-over archive** says what is in it, what is left out and where it is.
* **Outputs** are sorted, and the result stands first.
* **Chip & pads** says a wrong pin name at its field. For wafer.space the asynchronous inputs stand in groups.
* **Build experiments** says what is missing in place of a form that cannot start, and builds the value in use once.
* **The Design suite** has a named page for each part.

### Window and files

* **New timing constraints can be undone.** A failed circuit run opens its red box, also when another panel is enlarged.
* **The main menu** opens a list when the mouse rests on its row.
* **A tab that is dropped over the text** no longer moves the cursor there, and a place that refuses a tab shows it.
* **The text editor** no longer draws a colour square before a Verilog delay such as `#150`.
* **Terminals** have their own names, and the prompt no longer shows the name of the PC.
* **Updates and About** say in one line what is on, with versions that can be copied.
* **A shared ZIP without a project** is said to have none.

### Thin films, sensors and masks

* **A run card** can be renamed and moved to the trash, a damaged one too.
* **The film stack** takes the films of the process, turned the right way. **Peak fit** also fits a dip.
* **Fields that a choice does not use** are switched off, a refused value is named with its limit, and the window opens again where it was left.

## 0.5.0-rc.7 — 22 December 2026

**Windows 11 x64 release candidate. The installer is UNSIGNED.** It replaces 0.5.0-rc.6 and 0.5.0-rc.5, installs over them and keeps projects, builds, settings and the Linux environment.
**It is not an LTS release**: there is no support period, and no clean PC and no outside tester has tried it. This note was written before the installer was built. What is checked on the
installer itself is recorded beside the release, not here.

This version goes on repairing the window: about 130 steps since 0.5.0-rc.6. About four out of five of the about 500 places on the list are repaired now.

### Beginning with an empty project

* **A first circuit runs from an empty project.** Draw it or write it, press **Run SPICE**, and see the curves. No settings are needed for that.
* **A circuit without ground is stopped before the run** and says how to repair it. The simulator used to call it good and to draw noise.
* **A transistor in a size that its process does not have is said in plain words,** with the line and the way in which this process counts. SKY130 takes `w=1`, GF180MCU takes `w=1u`.
* **A clock that is no pin of the design is refused before the build.** A design without registers needs no clock.
* **A chip that is too small for its power lines** says so, and the green button leads to the setting.
* **A project of your own gets a README and a GUIDE about its own files,** and the form for a new project asks only what its kind of project needs.
* **A missing semicolon is named,** and the wrong line is marked in the text.
* **A missing part that lies in a file of the project** is named with its file, and one press adds it.

### Chip builds

* **A second build waits in line,** says for what, and starts by itself.
* **A build that needs more memory than Linux has** says so while it runs.
* **A stopped build keeps its finished steps** and the faults that they had found.
* **Two builds are compared** in words, units and changes first. **Results** has one card for each run, the newest open.
* **The slowest path stands in one sentence,** before any file.
* **What the clock review found stands in the window,** with the line and what to do.
* **A finding opens the setting that changes it,** and **Improve design** gives each step its button.
* **A chip without metal fill or seal ring says so.** It can be accepted with a reason.
* **A round of a foundry that is over is called closed,** with its day.
* **Your own analog block becomes files for a chip** (GDS, LEF and a Verilog frame) with one button under its layout check.

### Circuits, curves and layout

* **Curves have a Measure button** with the measurements that suit them. A result can be laid over the other runs of the project, and a circuit and its drawing stand in one picture.
* **Limits and the Monte Carlo experiment** are filled in as rows of fields.
* **A digital signal goes from its waveform into an analog circuit** with one command, with the voltage of the project.
* **The drawing editor never tears a wire off,** has Undo and Redo, and can be made larger.
* **A layout check says in plain words** which wires touch, or which wire is broken. **Show locations** goes to the place.
* **The layout view** shows the parts inside a drawing, sizes in micrometres and the layers of GF180MCU. A finished chip shows its picture at once.
* **Magic, KLayout and OpenROAD** get a screen as large as their place in the window, and Magic saves the parts of a drawing beside it.

### Text, window and files

* **The text editor has the colours of the program,** wraps texts, and marks the wrong line. **A second file opens to the side,** to read.
* **A project opens on the file and the line that were open last.** The title bar names the project, and a dot says that something is not saved.
* **Ctrl and the mouse wheel** make the whole window larger or smaller.
* **Show in folder** opens the folder in Windows.
* **The search finds the words that people type:** lint, power, submit, coating.
* **A project folder that is gone, or a service that is away,** is said plainly, with the ways out.
* **Adding files:** each file has its own row, and one name that exists does not stop the others.
* **Import of an FPGA project** looks through the folder and fills in its files, its top, its data files and its clock.

### Thin films, sensors and masks

* **A process step is added, changed, moved and removed with fields and buttons.** Nobody has to write JSON for it.
* **Masks:** sizes, places and layers are fields, the drawing stands in the layout viewer, and each finding of a rule can be shown.
* **Measured values of a coupon** are read in, compared and used in the window.
* **A length typed as nanometres in a field of micrometres gets a question.**

### After you install it

* **Results may be out of date once.** In a project whose drawing is put together from other drawings, all results made before 0.5.0-rc.6 have to be made again.
* **"Waive" is now called "Accept with reason",** and the dashboard says **Accepted findings**.
* **Way back:** 0.5.0-rc.6 opens the projects of this version, except where a new setting is used: then it refuses the project and names the setting. For 0.5.0-rc.5 see the section below.

### Known limits

* The installer is not signed, so Windows asks before it starts.
* About one quarter of the about 500 places on the list are still open. They are mostly wording, comfort and layout of the window. None of the open ones that we know gives a wrong result or loses work.
* These were tried with test programs and saved builds, not on a chip build that was running: the word about too little memory, the finished steps of a stopped build, and the line of waiting builds.
* Not tried by hand in the installed window: links in the browser, **Show in folder**, the update inside the program, and the wheel with Ctrl.
* IHP SG13G2 takes a transistor size without a unit as metres and calculates with it. Write `w=1u`.
* A second file beside the first one is for reading. One file at a time can be written.

## 0.5.0-rc.6 — 22 December 2026

**Windows 11 x64 release candidate. The installer is UNSIGNED.** It replaces 0.5.0-rc.5, installs over it and keeps projects, builds, settings and the Linux environment. **It is not
an LTS release**: there is no support period, and no clean PC and no outside tester has tried it. This note was written before the installer was built. What is checked on the installer
itself is recorded beside the release, not here.

This version repairs the window. Several complete projects were made in 0.5.0-rc.5 with mouse and keyboard only, and every place that was wrong, unclear or in the way was written down.
What is still open is in the list of known limits at the end of this section.

### Nothing you typed gets lost

* **Every way out asks first:** the x of a tab, closing the window, opening another project, reloading, an update. The question names each thing that is not saved.
* **Closing the window ends the program.** If a build runs, NanoMuck asks: go on in the background, or stop it. In the background it finishes the build, saves the result and then ends.
* **The project trash lists everything** that was moved there, also on earlier days, and brings it back to its place. A move to the trash has an **Undo**.
* **Rename a file and the project follows.** The settings that name the file change in the same step.
* **A file that was deleted outside** keeps its text on the screen, with **Save it again**.
* **Magic writes only the parts you changed.** Its command `writeall force` used to rewrite other files too. When a drawing uses a changed part of the process kit, a box offers to save your own parts.
* **A file can get a name that differs only in capitals.**

### Failures say why

* **A failed run names the file, the line and the reason,** and a button goes there. A warning of Verilator no longer stops a simulation; it is listed under **Problems**.
* **A circuit simulation that left a part out is red.** It used to be green with the result of another circuit.
* **"Runtime blocked" is gone while Linux is only slow or busy.** A tool is now ready, switched off, not installed, another version, or without an answer.

* **A failed run comes to the front** with its reason. **Open failing check** always opens something: the time of the failure, the line, the setting, or what the tool said.
* **A build whose clock reaches no register** no longer shows setup and hold timing as passed. Builds made before keep their old result: build again.
* **The same chip is not built twice by accident.** NanoMuck offers to watch the build that runs.
* **Monte Carlo measures like the limits of the project,** and says for each measurement whether it is inside. A measurement with `mean` gives another number than before: the right one.
* **A failed chip build keeps every check that ran** and names its tool's own error, the file and the worst place of a timing fault. Before, only the last sentence was left.
* **A cancelled run is called cancelled, not failed,** and hides no earlier result: not in the stages, not in an export and not in the signoff.
* **A run without limits is "Finished", not "Passed".** Green now means that something was compared.
* **The advice fits the fault.** After a hold fault, the big button no longer leads to the clock, which cannot repair it.
* **Nothing is claimed before the project is read:** the big button says **Reading the project** for that time.
* **Stopping a run that is older than a minute asks once.**
* **A chip build that has failed its timing already says so while it runs,** often more than an hour before its end, and offers to stop.
* **Start values that only an FPGA gives are named.** In a chip such a register starts at random. Every build checks it now, so a build can need a reset or a waiver that needed none before.
* **A design without a test is not simulated any more.** NanoMuck says what is missing.
* **A check that failed before your last change is asked for again.** The big button no longer calls such a project finished.
* **Two data files with the same name are never mixed up.** A test has to name them with their path.

### Circuits and drawings

* **One button chooses the circuit:** **Use this circuit** beside **Run SPICE** takes the drawing or the circuit file on the screen.
* **A number with a comma in a circuit file stops the run** with the line and the number to write. The simulator read `10,5k` as something else and said nothing.
* **A SKY130 transistor placed in Xschem can be simulated.** Its sizes were written in a form that the simulator did not know.
* **Masks:** no shape is lost and no two devices grow together without a word. If a finger or a lead would disappear, the export is refused and names it.
* **Simulations after the layout connect the pins by name.** If you once changed the order of the pins in a test circuit to make it work, turn it back to the order of the reference circuit. NanoMuck stops such a test and shows the line to write.
* **Cantilevers and bridges get a smaller anchor opening.** A saved mask set with one of them changes at its next export: the plate now covers the opening on every side. The mask set file itself does not change.
* **Drawings with parts from other files, and GF180 drawings with PNP transistors,** go through the layout check. A check made before this version has to be run once more.
* **Each layout run has its own button,** and a saved check that passed is enough for the two simulations after it.
* **The metal filler keeps the distance** that the foundry asks for beside wide metal. Chip builds made before are out of date for this reason.
* **The overview of the gates** draws at most 150 cells, so it no longer stops the window.
* **Layout files are drawn in the window** with the names and colours of the process and a scale bar, and the rule errors of a check are a list that leads to the place.
* **Saving in Magic never writes into the process kit,** and parts of a drawing are followed in every folder of the project.
* **The result of an AC analysis opens as people read it:** frequency on a logarithmic axis, decibels and degrees.
* **The settings of an analysis stay open** while you type into them.
* **Waveforms show signals that change a single time,** such as `done`. They used to be hidden as constant.

### Numbers

* **10,5 is read as 10.5** in every form. `1,000` can mean two things, so NanoMuck asks. A wrong number is said at its field and never changed in silence.
* **The calculators** show their results as tables, and **Keep in project** saves them.

### Projects and files

* **Recent projects** are on the start page and in the menus, and a project can be closed.
* **Project files end in `.nanomuck`.** Files that end in `.sbproj` open as before and keep their name.
* **Links to known web pages** open in your browser, and after an export NanoMuck says where the file is.
* **The window opens where it was** and as large as it was.
* **Only one window:** a second start brings the first one to the front.
* **The line at the bottom says what runs,** also in a project that is not open.
* **The Explorer works with the keyboard:** arrow keys, F2 for a new name, Delete for the project trash.
* **New files appear by themselves** in the Explorer. Names that Windows or Verilog cannot use are refused with the reason.
* **Search finds whole words** and the words on the buttons.
* **A new drawing project** knows its process, so the first layout check can start.
* **The stage Build says what is missing** when a project has no settings for a chip yet, and leads there.
* **A panel in large view stays large** when another column opens.
* **Every stage button opens the newest run,** and an output of an older one says **earlier run**.
* **The menu has Edit, Run, Tools and Terminal again.**

### Colours

* **Seven families of colours** (Mint, Ocean, Violet, Paper, Rose, Graphite, Christmas), and **Soft light**, a theme between dark and light. Choose them in the IDE settings or in the View menu.

### Faster

* **The results no longer flicker** while a build runs, and the list is asked for only when a run starts or ends.
* **Linux stays awake while you work** and for up to 10 minutes after the last use, so the next check starts at once. It keeps some memory in use for that time.

### After you install it

* **Results may be out of date once.** In a project whose drawing is put together from other drawings, all results made before this version have to be made again.
* **Way back:** 0.5.0-rc.5 does not open files that end in `.nanomuck`. Rename the file to `.sbproj` first. A project that uses a new setting (own blocks in a chip, a time or a range in a Monte Carlo measurement) is refused there: take the setting out, or keep a copy.

### Known limits

* The installer is not signed, so Windows asks before it starts.
* More than a third of the more than 500 places on the list are repaired, among them nearly all that could give a wrong result or lose work. The others are mostly wording, comfort and layout of the window.
* A real chip build without a clock was not run again after its messages were changed.
* The saving rules of Magic were tried in the real Magic, not by hand in the window inside NanoMuck.
* The early word about failed timing was proven on saved builds, not on a build that was running.
* Several files cannot be open side by side yet: another file takes the place of the open one, and NanoMuck asks first if something is not saved.

## 0.5.0-rc.5 — 22 December 2026

**Windows 11 x64 release candidate. The installer is UNSIGNED.** This is the first version that is meant for everybody; the versions before it were not
public ([what they brought](RELEASE_HISTORY.md)). **It is not an LTS release**: there is no support period, and no clean PC and no outside tester has tried
it. This note was written before the installer was built. What is checked on the installer itself is recorded beside the release, not here.

### The program has a new name

The program is called NanoMuck now. It was called Wafersmith in 0.5.0-rc.4 and SiliconBench until 0.5.0-rc.3. It is the same program. If you used it under an old name:

* **NanoMuck installs beside the old program.** It has a folder, settings and a Start menu entry of its own, so the list of recent projects and the window's settings start empty. Your
  chips from the **Learn** labs are in the settings of the old program: export them there (**Export my work**) and import them here (**Import work…**). The ticks of the lessons in
  **Learn the IDE** start again, and so do the paths of your own tools and your answers to **Run code from this project?**
* **The Linux environment goes on working.** If there is none with the name `NanoMuck`, the program uses `Wafersmith`, and then `SiliconBench`. Nothing is downloaded again. So do not
  remove it while you use NanoMuck. Its disk can be inside the folder of the old program: before you uninstall that program or delete its folder, look at the line `installLocation` in
  `%LOCALAPPDATA%\Wafersmith\runtime-setup.json` or `%LOCALAPPDATA%\SiliconBench\runtime-setup.json`. In commands of these guides write the name that `wsl --list` shows.
* **Your projects open as before, with the builds of Wafersmith.** The hidden folder `.wafersmith` of a project keeps its name, so nothing has to be built again. The recorded tool versions
  (`wafersmith.lock.json`, `siliconbench.lock.json`), the tool requirements and a ZIP made with **Share project** are read as before. The runs of SiliconBench stay in the folder
  `.siliconbench` beside it; NanoMuck does not show them and does not change them.
* **Only one of the programs can be open at a time,** because they use the same local port. NanoMuck says which one is open. Its background service can keep running after its window
  is closed: if the message comes back, restart the computer.
* **Environment variables have new names.** If you set one yourself: `WAFERSMITH_…` is now `NANOMUCK_…`. The old ones are not read.

### Changed since 0.5.0-rc.4

* **A chip with a pad ring no longer ends with pad-ring findings that nobody can fix.** Magic checks the pads as simplified drawings, and reported `nwell.4` and "illegal overlap" where the
  real pads have no fault. NanoMuck now checks each of these places on the real layout, and follows the supply metal around the whole ring. A finding passes only with that proof. A
  real short, a supply rail in two pieces or a rule that comes back still fails the build. So does an error that only the real layout has.
* **Each finding says where it is:** its rule, layer, coordinates and pad cells, whether it is a fault, and why. Open it with **Show locations**.
* **Check the pad ring again** does this for a build that you already have. It takes some minutes and builds nothing.
* **Problems have buttons that act on them:** check again, show the locations, open the build settings that change the result, or write the timing constraints.
* **The start page has two ways in:** **Create new project** and **Examples**. In a low window the page scrolls, so **Create project** is always within reach.
* **Waive…** is always visible at a finding that asks for a decision. It used to appear only under the mouse.
* **"Settings saved" is said as soon as it is true.** It used to wait until every tool had answered.
* **When Linux is slow to answer, NanoMuck says so and asks again by itself.** It used to say "Runtime needs attention" until you looked for the reason.
* **A new logo.**

### New

* **A plus button in the Explorer adds files.** Choose the kind of file (`.sv`, `.v`, testbench, schematic, layout, timing, C and more), type a name, and it is in the project: with its ending, in
  its folder, and in the list that the simulation and the build use. The same window copies files you already have from this PC.
* **The cells a build may not use are ticked in a list** (`EXTRA_EXCLUDED_CELLS`). **Leave out cells…** beside the LibreLane variables lists every cell of the project's
  library with a sentence on what it is and, after a build, the slowest step of each cell and how often it is in the chip. It marks the weak ones: the smallest NOR and
  AND-OR / OR-AND-invert gates with three or more transistors in a row. On the GF180 library these are exactly the 11 gates that were left out by hand in the RISC-V chip.
* **An (i) beside the fields says what they are for, in one sentence:** in the settings, the new-project form, the analysis, the chip plan, the build, the imports and the micro and nano forms.
  In the waveform viewer, in lists you tick and in search boxes, the words beside the box say it.
* **A whole chip with its own pads: RISC-V Microcontroller Chip.** The small RISC-V computer (a 32-bit processor, RV32E, with memory, inputs and outputs, a serial port and a timer)
  as a complete GF180MCU chip on the template of wafer.space: a ring of 56 pads with protection against static discharge, power pads, a seal ring around the chip, and metal
  fill. Its build on 20 December 2026 was accepted with every check passed, and so was the official precheck of wafer.space. It is a teaching design; no chip of it was made, and nothing was sent to anybody. wafer.space had no open run on 19 December 2026
  ([the guide](../examples/mcu-chip/GUIDE.md)).
* **wafer.space Chip Lab is offered again**: a counter as a whole chip, the smaller start. With the two, **New project** has 20 samples, two for each of ten areas
  ([examples](user-guide/EXAMPLES.md)). The first build of either one downloads its own chip tools, several GB.
* **Your own design can become a whole chip.** In a project without a target, the wafer.space window names the settings that are missing and then offers **Add the pad frame**: wafer.space's pads
  with their protection against sparks, the power pads and the seal ring around your module. A timing file made for the module alone stays in the project but is not used there: it would replace the one
  of the frame and leave the chip without a clock. The small RISC-V chip was made this way too, from an empty project, and its build came out the same as the sample.
* **You can simulate a circuit that you drew.** The page of an Xschem sheet has the button **Simulate this sheet**; **Run SPICE** then uses that sheet. A new project with a drawing remembers the
  chosen process, so Xschem opens with its symbols and the simulation uses its models ([Circuits](user-guide/ANALOG_WORKBENCH.md)).
* **The installer brings the licence files of all packages along** (`THIRD_PARTY\third-party-licences.zip`), and **About** says which texts there are.

### Changed

* **The background service is offered as a whole under the GPL, version 3 or later,** because it contains KLayout. Our own source code stays under the Apache License 2.0, and so does the
  window. The complete source of both is part of the release. [NOTICE](../NOTICE) and [the source offer](../THIRD_PARTY/SOURCE_OFFER.txt) have the details.
* **The service no longer answers in a browser.** The pages are in the window only. `http://127.0.0.1:8765/` shows nothing any more; the API is where it was.
* **Setup does not depend on the language of Windows any more** when it looks whether WSL works. When virtualization is switched off in the firmware, it says what to switch on. On a PC that has no WSL yet,
  Windows asks for an administrator first. Only stand-ins were used to test this; no PC with another language was tried.
* **A program of the chip tools that asks a question no longer waits for ever:** every command in the Linux environment now gets an empty input.
* **Run review explains the messages of a whole chip.** A chip with pads brings about 28,000 lines with the word "warning" or "error" from the tools, because the same small cells are in it thousands of times.
  Lines of one kind now share one entry, the known ones have their reason, and where a line could mean a fault, NanoMuck looks into the files of the run first. The record of such a run also names the tools of
  wafer.space that really ran; before, it named those of the normal environment. Long logs are read to their end (up to 256 MB each); before, reading stopped after 8 MB.
* **The wafer.space window shows the setup and hold times of all nine corners after a build.** The table was planned, but it never appeared for a real build. The results of such a chip also name its
  real top cell (`chip_top`) and the constraints of the template, which the build found complete.
* **One failed question to WSL no longer ends a chip build** when NanoMuck looks for the folder of the design: it asks again, and if that does not help, the message says what WSL answered.
* **Typing numbers in the layout editor works.** The program no longer changes a number while you type it, negative numbers are possible, and a corner may pass the opposite one.
  Before, 1860 could become 2860.
* **A simulation tidies up.** Each Verilator run left the program it had built in the temporary folder of the Linux environment, up to 150 MB a time. It is removed now when the run ends,
  fails or is stopped. What older versions left there goes when Linux clears its temporary files.
* **A saved file keeps its line ends.** A change that you take back leaves the same file, so an earlier result stays valid.
* **Problems shows why a test failed**, in the words of the testbench, and not only "Verilog $stop". A transistor whose size differs between layout and reference is named in words too.
* **In a project with a circuit and a chip, the next step is the RTL simulation** when only the circuit was simulated. Saved analysis settings mark older results as out of date at once.
* **F5 works as soon as a new project is on the screen.** Before, the window was busy until it had checked the tools, half a minute on a slow PC, and F5 did nothing without a word. When F5
  cannot start a run, it now says why.
* **The layout of a whole chip is complete at first sight.** A chip has many more shapes than one picture can hold. The viewer stopped at the limit, and half of the pads were missing. Now
  it leaves out small shapes in all layers alike and says from which size on it draws. Cell outlines and names are light on the dark picture; they were black.
* **An enlarged panel shows every tab that comes to its front.** A waveform that opened there stayed black. A file opened from an enlarged **Results** ends the enlargement, so it can be seen.
* **The list of the process kits is there at once.** On a small PC it took 27 seconds, and until then a new project could not choose GF180MCU or IHP. It is half a second now.
* **A click on the edge of a tab keeps its panel open.** In the side regions a click on the outer part of the active tab could fold the panel away.
* **The Quantised inference lab stays in front** when a simulation that it started ends. The waveform is in a new tab, and a note offers it.

### Removed

* The unused window of the service with the packages pywebview, pythonnet and clr-loader, and the script that made a shortcut for it. The service program is about 6.5 MB smaller.
* **The solutions of the Learn course are not in the public source.** The course itself is complete. The tests that need the solutions are skipped without them, and say so.

### What was run with the real tools

On 20 December 2026, on one developer PC, from source and without the window. This list was written before the installer was built. All 20 samples started from **New project** and were left as they came.

* **Both whole chips on GF180MCU, each with every check passed and the official precheck of wafer.space clear:** RISC-V Microcontroller Chip and wafer.space Chip Lab. Each took about an hour. The test program of the
  microcontroller passed in both simulators with 907 steps compared. Only the source was simulated: there is no simulation of the finished gates for these chips.
* **Chip builds of single blocks, each accepted with every check passed:** seven on SKY130 (Counter Lab, FIFO Lab, Tiny8 Processor, Portable inference MAC, Build Experiment Lab, and the digital halves of PWM to Analog
  Lab and Sine DAC Lab), one on GF180MCU, one on SG13G2, and the three Tiny Tapeout samples on IHP SG13CMOS5L. One of the Tiny Tapeout builds stopped the first time, because one question to WSL failed while the PC
  was busy; the reason was not recorded. NanoMuck now asks again and records the reason, and the repeated build passed.
* **Circuits and layouts:** RC low-pass, SKY130 Op-Amp, PWM to Analog Lab, Sine DAC Lab and the two process node samples met all their limits. The five of them that have a layout passed the rule checks and the comparison,
  and their extracted circuits met the limits.
* **Proofs:** the equivalence and the formal checks of FIFO Lab passed.
* **Films, sensors and the empty project** opened without a warning. The process sample says on purpose that nine of its values are not confirmed.

Not run again for this version: the experiments with several builds, the sweeps over corners, the Monte Carlo runs, and the checks of the exported Tiny Tapeout repositories
([0.5.0-rc.3](RELEASE_HISTORY.md#what-was-run-with-the-real-tools) has them).

### Known limits

* **The installer is not signed.** Windows warns about it, and Smart App Control blocks it ([Install](user-guide/INSTALL.md)).
* **The limits of [0.5.0-rc.3](RELEASE_HISTORY.md#known-limits) and of the versions before it still apply,** except where a point above says otherwise.
* **On GF180MCU and IHP a corner changes the transistors only,** and the kit's random variation on the IHP processes works in one way only.
* **A pad ring of your own on SKY130 is not ready.** In a trial with the RISC-V design, the fill of the second metal layer broke two rules of the kit beside the wide supply wires. For a whole chip of your
  own use the frame of wafer.space on GF180MCU.
* **The values in the samples for films, MEMS and nano are for teaching.** No laboratory has checked them.
* **No lawyer has read the licence texts.** They are the project's own reading of the licences.
* An accepted build means that the checks on this PC passed. It does not mean that a foundry or a shuttle takes the design, and nobody has made a chip with this version.
