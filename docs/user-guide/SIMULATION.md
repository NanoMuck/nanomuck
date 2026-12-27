# Simulate a digital design

A simulation runs your circuit on the PC before anything is built. The **testbench** is a second Verilog module that
drives the inputs and compares the outputs with what they should be. NanoMuck compiles both with **Verilator**, runs the
result and keeps its messages and its waveform.

On this page: [run a simulation](#run-a-simulation), [make a test](#make-a-test), [several tests](#several-tests), [read the result](#read-the-result),
[break it and repair it](#break-it-and-repair-it), [what a pass means](#what-a-pass-means), [which lines the test reached](#which-lines-did-the-test-reach),
[messages in plain words](#messages-in-plain-words), [files that the code reads](#files-that-the-code-reads),
[a second simulator](#a-second-simulator), [if it does not work](#if-it-does-not-work).

## What you need

- A project with a testbench. Every digital example has one, and NanoMuck [makes one](#make-a-test) from the pins of your own
  circuit. The module with which the simulation starts stands in **Project settings**, part **Simulation**. The list below the
  field shows the modules of your files, the tests first; you can also type the name. A module may have another name than its
  file. A project can have [several tests](#several-tests).
- Verilator. On Windows it runs in the Linux environment that **Runtime setup** installs; the service of NanoMuck starts it
  there. You do not open Linux yourself.

## Run a simulation

1. Open the project. A new one from the **Counter** example is a good start.
2. Press **F5**. The same run starts from **Run simulation** in the top bar, from **Simulate** above the editor, and when you
   search (Ctrl+Shift+P) for **Simulate RTL**. The file you are editing is saved first.
3. A project that was not made on this PC asks once **Run code from this project?** A testbench is a program. Say yes only if you
   trust who made it ([Trusting a project](WORKSPACE.md#trusting-a-project)).
4. When two files of the list hold a module, a package or an interface of the same name with different text, NanoMuck asks first which one counts. Press **Use** with the name of
   the file: the other one goes out of the list of files and stays in the project. Then start again. With **Start all the same** the simulator takes the
   first file of the list for a module, and the result names this file and says *Needs review*, not *Passed*. For a package or an interface it is not certain which one a run takes. You are
   asked again when one of the files changes. **Cancel** starts nothing. Icarus Verilog stops at the second file, also when both have the same text: there you are asked before each run.
5. The panel **Run output** opens at the bottom. It shows the time and how much the run has written. **Stop** ends a run that takes too long. What it
   wrote until then is kept: the waveform can be opened, and the panel names the folder. From 1 GB on the panel says that the run is large. Then
   the test often never reaches `$finish`.

The top bar button names the next step of the project, so it can have another label, for example **Build chip**. F5 always starts the simulation.

### Make a test

NanoMuck writes a test from the pins of your circuit, with its clock and its reset. You say what the circuit should do.

1. Save your circuit (Ctrl+S). The pins come from the saved file.
2. Press the plus button of the Explorer (**Add files**), choose **Testbench**, and type a name, for example `my_test`. With more
   than one circuit in the project, choose the **Circuit to test**. When the project has a test already, leave the tick
   **Run it as a test of its own** on: F5 then runs both, one after the other. When the window says that the file of your
   circuit is not in **Circuit files**, add it there in Project settings first. When it is in **Test files**, take it out of that list.
3. Press **Add file**, then F5. The run fails, and that is right: *No expected value is written yet. count is 0 here.*
   In **Run output** press **Open waveform (my_test.vcd …)** and look at every pin. **Open failing check** in the top bar goes to
   the line in the test that ended the run.
4. Below the line with `Set the inputs here`, write what the inputs should be, for example `enable = 1;`. A circuit that has only a
   clock and a reset does not have this line.
5. Go to `CHECK`. Take the `//` away from the line below it, and write a number in place of `EXPECTED`. Press F5 again. The run passes
   when the circuit gives this number.

**Write what the circuit should do, not what it does now.** A number that you copy from the failed run always passes, also when the
circuit is wrong. For more checks, change the inputs again, copy the last line with `repeat` to wait for more clocks, and write another
line with `if`, `$fatal` and `checks = checks + 1;`.

*Guessed* beside a clock or a reset means that NanoMuck is not sure. Look at this line yourself. For a reset it is sure only when a
clocked block waits for its edge and nothing in the code speaks against it: `always @(posedge clk or negedge rst_n)` works at 0.
Otherwise it looks at what the code does with the reset. When that says nothing, it takes the edge of a clocked block that asks for the
reset. Without such an edge, or when the code says both levels, the name decides. When code and name do not agree, the line says so:
*guessed: the code says 0, but the name says 1*. When the reset of your circuit works at the other level, change the 0 and the 1: in this
line, and where the test lets the reset go.
For some pins, for example an interface or an array, NanoMuck cannot write a test yet. The file then has only an empty frame, and the
window says why. With the tick **Run it as a test of its own** F5 runs this frame as well. It says nothing about your circuit until you
have written the test.

### Several tests

A project can have up to 64 tests, for example one for the reset and one for a long run. F5 then runs all of them, one after the other,
also when one fails. The button in the top bar and the one above the editor say **Run all tests**.

- **One more test:** press the plus button of the Explorer and choose **Testbench**, or bring the file with **Choose files from this
  PC…**, and leave the tick **Run it as a test of its own** on. When the file is in the folder already, search (Ctrl+Shift+P) for
  **Add another test…** and choose its top module. The list also has the tests in files that the project does not use yet, for example of
  a test that you removed: **Test files** then shows the file with a tick, and **Add test** makes it a test file of the project. When two
  such files have a module of this name, give the tick to the one you mean.
  With a new file the first test and its last result stay as they are.
  When the first test has read this file until now, it no longer does, and it has to run again.
- **Change one:** press **Change…** beside the test in **Run output**, or search for **Change the test…**. You can change its name, its top
  module and its files there, and behind **More** its simulator (every test but the first one can run in Icarus Verilog), its options and
  its [random number](#options-and-random-numbers).
  **Remove this test** takes it out of the project. Its file stays in the folder, and the message has **Undo**.
- **Which files a test reads:** a ticked file belongs to the test. Another test reads it only when it has the tick, too. A file that no
  test has ticked, for example a model of a memory, is read with every test.
- **Waveforms:** the switches for them in **Project settings**, part **Simulation**, are those of the first test and count for all.

**Run output** has one line for each test: how it ended, how long it took and what it said. Click a name to see the output of
this test below. **Open waveform** shows its signals. **Run** starts this test alone, and **Run failed tests again** only those that have
failed. **Stop** ends the test that runs and starts none of the others; what has ended before keeps its result. In the Overview the
simulation is *Passed* only when every test has passed, and a [chip build](ASIC_FLOW.md) says before it starts when one has failed.

A test is **Out of date** when the design, one of its own files or a file for every test has changed since. A change in the file of another
test does not count for it.

An older NanoMuck refuses a project with several tests, and one whose test has options or a random number. It changes nothing in it. When it
offers **Use good settings**, look at them first: they can be from the time before the other tests, and the file with the tests then lies
beside them as *damaged*. After you have removed the other tests here, older versions open the project again, when the test that is left
runs in Verilator and has no options and no random number.

### Options and random numbers

A test can be told something when it runs, so one file is enough for a short run and a long one. It reads an option like this:

```verilog
integer len;                                       // in the module
if (!$value$plusargs("LEN=%d", len)) len = 10;     // at the beginning of its initial block
```

Search (Ctrl+Shift+P) for **Change the test…**, open **More** and write `+LEN=20` under **Options**. Write one option in each line, as
`+NAME` or `+NAME=value` and without spaces. Options that change the simulator itself, such as `+verilator+...`, are refused.

Random inputs find mistakes that nobody has thought of. But a simulator does not throw dice: without a number `$random` and `$urandom` give
the same values in every run. **Random number**, also behind **More**, has three choices:

| Choice | What happens |
| --- | --- |
| **None** | Every run has the same values |
| **The same each time** | Every run has the number in the field, and with it the same values. Another number gives other values |
| **A new one each time** | Every run has a new number. After a failure the same number is taken again until the test passes, so you see whether your correction helps |

In Verilator the test has nothing to do for this. Icarus Verilog gives `$random` the same values whatever the number is, so there the test
has to read it. Put these lines into the test, and write `$random(seed)` in place of `$random`:

```verilog
integer seed;                                      // in the module
if (!$value$plusargs("seed=%d", seed)) seed = 1;   // at the beginning of its initial block
```

Without such a line the result says *The test does not read +seed, so the random number changes nothing in Icarus.* The number is given to
the test as the option `+seed`, so do not write this option yourself as well.

**Run output** shows the number of the run, for example *Random number 48213*. Beside a failed test **Run again with this number** starts the
same test with the same number in the same simulator. Every run keeps its number: open an older one from
[**History**](WORKSPACE.md#history-all-runs) to see it. To try one number again and again, write it under **The same each time**. When the
test has another number by now, **Run output** says so and where to write the old one. A change of the options or of this choice makes the
last result **Out of date**.

## Read the result

**Run output** shows, from top to bottom:

| You see | It means |
| --- | --- |
| **Verilator ready**, with its version | The simulator is there. If it is not, **Open Runtime setup** is beside the reason. When it **gave no answer**, nothing is missing: Linux may be busy, and **Ask again** asks once more |
| **This session** | The run you just started, or an earlier one that you opened. It stays here until another run begins |
| **Last recorded run** | The newest saved run: no run in this session yet, or one that began after the run you look at, for example with the [second simulator](#a-second-simulator). **Out of date** says which part of the project changed since |
| The first error with its file and line, and what to do | What the compiler or the testbench said, in plain words where NanoMuck knows the message. When your test printed `FAIL: ...` and then stopped with `$fatal`, this line stands here. **Open** with the file and line goes there |
| **Details: the tool's own words** | The errors as the simulator wrote them; the whole text is in the log |
| **Open waveform (…)** and the other outputs | The files of this run. **Show in Results** lists them in the Results library |
| **Technical command and log** | The exact commands, to copy, and every line the tools printed |

A run that wrote a waveform also opens it as a new tab. While you type, the tab stays behind and a message offers it.
[Waveforms](WAVEFORMS.md) explains the viewer.

Errors are in **Problems** too (Ctrl+Shift+M). Click one to go to the line in the source. Warnings of the compiler do not stop a
simulation. They are in **Problems** as well, also after a run that passed: read them once, because they often name a real mistake.
When a test fails and the same run has warnings about widths or pins, the result says so and names the first of them. Look there first:
a value that is cut off is often the reason.

### Messages in plain words

One mistake can make many messages. **Problems** puts them together: a signal that is one bit too short is one entry, *x has 9 bits, and 7
places use it with 10 bits*, and it opens the line that declares the signal. Only you know which side is wrong. Correct the declaration when
the signal has to hold all of these bits, and leave it when it is right. When the signal is longer than its places, the first of these lines
opens. If the lines read the signal, its upper bits are cut off there: take the bits you need yourself, for example `i[3:0]`. If the lines set
the signal, the missing upper bits are filled up, and the lines can stay if that is what you want. A number that does not fit is another case:
a signal with 8 bits never reaches 300, and no shorter way to write 300 helps. Give the signal more bits, or take a smaller number. A line in a
module that is placed 15 times is one entry too. **Details: the tool's own words** below an entry has the messages as the simulator wrote them.
Of several errors, repair the first one first: the others can follow from it, also those in the next file.

| Message | What it means |
| --- | --- |
| No file on the list has the module … | The code uses a module that none of the files has. NanoMuck looks for this before the run starts, and says a similar name or the file that has it. When it is not certain that this run needs the module, for example because it is built only in some cases, this is a warning, and the run starts. A file of the list can have the module in a part that this run leaves out: the message then names the `ifdef` that hides it, or `translate_off`. Take the module out of that part. If every run should have the part, give its name a value in the settings: `{"FAST": "1"}` for the name `FAST`. Write this in place of `{}`. When names are there already, add a comma and `"FAST": "1"` in front of the last `}`. The field is in **Project settings**, part **RTL inputs**. Tick its box first: **Switches for `ifdef** |
| … has 8 bits, and … that it gets has 16 | The two sides of a line, or a pin and its signal, do not have the same number of bits. Upper bits are cut off, or missing ones are filled up |
| … is not known here, or is not declared | A name that is written in another way at another place. Capital and small letters count |
| … keeps its old value in some cases | The block does not set the signal in every case, which makes a latch. Set it at the start of the block |
| This line stands in a block with a clock and uses = | Write `<=` behind `@(posedge clk)`, and `=` in a block without a clock |
| … is set in more than one place or block | Every signal has one block or one `assign` that sets it |
| … gets its value from 2 assign lines | The same fault with `assign`. No simulator says it: where the two values differ, Icarus shows `x`, and Verilator, which knows only 0 and 1, shows no `x`. NanoMuck finds it in the text of the circuit |
| The module … stands twice, or a package or an interface stands in two files | In one file: remove one of the two, or give it another name. In two files: take one file off the list, or give one of the two another name. Without the question before the run, Icarus Verilog says only *syntax error* at the first line of the second package |
| … is an output, but the module lets it go (z) and reads it again | A wire that two chips share, such as the data wire of I2C, is an `inout` |
| … is not used | Nothing reads the signal. Often a wire is forgotten |

A message that is not known here stays as the simulator wrote it.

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
- **Rules for random numbers do not work in Verilator 5.020.** It reads a rule such as `constraint small { x < 10; }`, leaves it out
  with a warning and goes on, so `x` can have any value. A test that prints `PASS` is then *Needs review*, not *Passed*. The result
  names the first of these lines, and **Problems** lists them. Write the limits yourself: `value = 10 + $urandom_range(20)` gives a
  number from 10 to 30. Do not write `/* verilator lint_off CONSTRAINTIGN */` in the code: it hides only the warning. The rule is
  still left out, NanoMuck cannot see it, and a test that prints `PASS` counts as *Passed*.
- **The calls `constraint_mode` and `rand_mode` do nothing there either.** `constraint_mode` would switch a rule, and this Verilator
  leaves out the rule itself, too, so it never counts. After `rand_mode` the variable stays random or fixed as it was. Such a run is
  *Needs review* too. Choose with an `if` which limits count, and write a value that you want to keep again after `randomize()`.
- When the lines can mean both, for example `11 of 12 tests passed`, or `ERROR: got 3` and then `PASS`, NanoMuck shows them and
  says that it cannot tell. The same when the last line has a word such as `wrong` or `failed` and NanoMuck does not understand it.
- A pass covers the cases that the testbench tries, nothing else. **Lint**, formal checks and the reset review look at the design in
  other ways ([Characterization and signoff](../characterization-and-signoff.md)).
- A simulation does not show what happens when a signal goes from one clock to another. As soon as the design has two clocks at its
  pins, the Overview lists the **Clock and reset review** as a check that was not run yet. It is in **Characterization & signoff**, part **Digital checks**, with the button **Run review**.
- A simulation of the source says nothing about timing on the chip. The chip build checks that ([ASIC flow](ASIC_FLOW.md)).

## Which lines did the test reach

A line that no test ever used can hold any mistake, and the test still passes. To find such lines, tick **Measure which lines the test
reaches** beside **Simulate** in **Run output** and start again. NanoMuck keeps the tick for this project on this PC. It changes no result
and no file of the project. Without the tick a run is as before.

After the run, **Run output** has the list *Lines the test never reached*:

- *src/counter.sv: 4 of 5 lines reached* counts only lines that the simulator can count: those inside `always`, `initial`, functions and
  tasks. `assign` lines and declarations are not in the number. A file without a counted line is named, too.
- *counter, line 15* was never used. Press it: the editor opens there. In the editor such a line has a bar beside its number.
- *counter, line 14: the condition was never true* was used in part, here an `if` that never went into its block. *The condition was never
  false*, *this case never came* and *this block never came to its end* are the others. In the editor the bar of such a line is broken.
  Verilator counts a block at its end. So a block in which the test ended, or that waits for ever, is on the list although it began.
- *counter, line 20: not known, because the code can leave this block before its end, where Verilator counts*: `return`, `break`, `continue`
  and `disable` jump over the count of the `if` or the `case` that they stand in. A loop that is left with `break` or `return` has no count for
  this pass either. When such a block has no count, nobody can say whether it was used, and the number leaves its lines out. Look at the
  waveform, or put a `$display` into the block for one run.
  A function, a task and an `always` are counted however they end. So a function that nobody calls is *never reached*, also with a `return` in it.
  The other way round, a line behind such an early way out counts as reached together with its block, also when it was skipped.

Then give the test a case that uses the line, or ask whether the design needs the line at all.

**Reached is not tested.** It means only that the line was used. Whether its result is right, the test has to compare.

With several tests there is one list for all of them: *Lines that none of the 3 tests reached*. Tick the box and press **Run all tests**. A
test is left out, with the reason, when it runs in Icarus, when its last run did not measure, or when its result is out of date.

When you change a file, its bars go away, because its lines can stand elsewhere now. Simulate again. Only Verilator can count lines: when
every test runs in Icarus, *Icarus cannot measure lines.* stands in place of the box.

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

Two simulators do not read every line of SystemVerilog the same way, so a second one is a cheap extra check. Search (Ctrl+Shift+P)
for **Simulate with Icarus Verilog**, or choose **Simulate with Icarus** in the **Design suite**, view **Tools & workflow**. **Run output**
shows this run like every other one, with the name of its simulator. It runs the first test once, and F5 goes on with Verilator. A test that
shall always run in Icarus gets it in [its window](#several-tests). More on this: [Design suite](DESIGN_SUITE.md#compare-rtl-simulators).

When the test passes with one simulator and fails with the other on the same files, the result and **Problems** say *The two simulators do
not agree*, and the result is not green. A run that was stopped, or in which the test itself said nothing, is not compared, and neither are
two runs with different random numbers. Often a signal
has no value at the start: Icarus shows it as `x`, and Verilator takes 0 or 1. Give it a value in the reset. Or the test changes an input at
the same moment as the clock: change inputs with `<=`, or at the other edge.

## Circuits and layouts

In an analog project the same key runs the circuit simulation (**Run SPICE**), and in a layout project the layout check. A project
with several parts has the buttons **RTL**, **Analog** and **Layout** above the editor; they choose what F5 runs. See the
[analog workbench](ANALOG_WORKBENCH.md). Limits on curves, which make a wrong circuit fail, are in
[Characterization and signoff](../characterization-and-signoff.md#limits-on-curves).

## If it does not work

| What you see | What to do |
| --- | --- |
| **Verilator unavailable** | Choose **Open Runtime setup**. [First run](FIRST_RUN.md#the-tools) explains each state |
| **Verilator gave no answer** | Nothing is missing. Linux may be busy, for example with a build. Wait a little, then choose **Ask again** |
| The button is grey | Point at it: it says why. Often another run is still going |
| An error with a file and a line | Press **Open** with that file and line, or click it in **Problems**. Repair the first error first; the others often come from it |
| A file is on the list of files, but not in the folder | Put it back, or press **Open the list of files** and take it off the list |
| No file on the list has the module … | The message names the file or a similar name when there is one: press **Use …**, or correct the name. Otherwise add the file to **Circuit files** in **Project settings** > **RTL inputs** |
| No file of the simulation has the module … | The settings name another module than your files have. The message says which modules there are. Press **Use … as top**, or choose the module in **Project settings** > **Simulation** |
| A data file was not found | The code reads the contents of a memory with `$readmemh` or `$readmemb`. Put the file beside the source that reads it: [Files that the code reads](#files-that-the-code-reads) |
| The test bench ended this run itself, with $stop | `$stop` always counts as a failure. At the end of the test write `$finish`. Behind a check it means that this check failed: use `$fatal(1, "what is wrong")` there, so that the run says it in your words |
| Between … and … an operator is missing | Two parts of an expression stand side by side. Write what connects them, for example `&` for *and* |
| Unsupported: covergroup | Verilator does not count for you which cases a test has tried. Count them yourself: one variable for each case, and a check at the end that none of them is 0 |
| Unsupported: ## … | Verilator does not know `##` inside an `assert`: not a range such as `##[1:3]`, and not one number such as `##1`. For exactly one clock later, write `a \|=> b` in place of `a \|-> ##1 b`. For more clocks or a range, write the check in an `always @(posedge clk)` block, and count the clocks there with a variable |
| The run never ends | The testbench never reaches `$finish`. Choose **Stop**, then give the testbench a limit on the number of clocks. The waveform up to there is kept and listed with its run. From 1 GB on the log says how large the run is |
| The disk is almost full, so NanoMuck stopped this run | Less than 1 GB was free, and this run had written more than that. Look if the test reaches `$finish`. The files of the run are kept: delete its folder in `.wafersmith/runs` when you do not need them. A run on a disk with room is never stopped, however long it is |
| No waveform | See [The waveform file](#the-waveform-file) |
| A message you do not know | Look in [Troubleshooting](../TROUBLESHOOTING.md) |
