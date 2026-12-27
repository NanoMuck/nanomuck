# Characterization, variation and signoff

One simulation shows that a design works once. The panel **Characterization & signoff** holds the checks that ask more: is the code clean, does a rule hold in every case, does the circuit work
with other voltages and with parts that are not exact, and what does the target of the chip demand.

**Open it:** search (Ctrl+Shift+P) for **Characterization & signoff**, or press **Verify & characterize** in the Overview.

On this page: [how the panel works](#how-the-panel-works), [digital checks](#digital-checks), [timing paths](#timing-paths), [CACE](#cace-a-circuit-under-many-conditions),
[Monte Carlo](#monte-carlo-parts-that-are-not-exact), [limits on curves](#limits-on-curves), [hot, cold, slow and fast](#test-hot-cold-slow-fast), [signoff](#signoff-and-handoff), [where the results are](#where-the-results-are).

## How the panel works

It has four tabs: **Digital checks**, **Analog characterization**, **Signoff & handoff** and **Runs**. Each check is a card that says what it finds and what it does not find. The mark on the card:

| Mark | What to do |
| --- | --- |
| **Ready** | Press the button. The run appears in the tab **Runs** |
| **Needs setup** | The project does not describe this check yet. **Set up in Project settings** opens the right place |
| **Needs tools** | A tool does not answer. Open **Runtime setup**, then press **Check again** |
| **Needs a build** | Only for **Timing paths**: run **Build ASIC** first |

A finished run means that the tool came to its end. Open its report and read what it says.

## Digital checks

| Card and button | What it finds | What you need |
| --- | --- | --- |
| **RTL lint**, **Run lint** | Suspicious code: widths that do not fit, unused signals, missing cases | Verilog files. Start with this one |
| **Formal checks**, **Run formal checks** | Whether a rule that you wrote holds for *every* input, up to a number of clocks or without end (induction) | Rules written as `assert` in an extra module. Set up **Formal checks** in **Project settings**, **Digital verification** |
| **Reference equivalence**, **Run equivalence** | Whether two descriptions always do the same | A second description of the same function, set up in the same place |
| **Clock / reset review**, **Run review** | Signals and memories that go from one clock to another, and resets that end out of step with the clock | Verilog files |
| **Draft constraints**, **Draft constraints** | Nothing. It writes a first timing file from your ports and your clock | Verilog files and a clock |

The proof reads only the files under **Files of the proof**: those with the rules, and those of the circuit that the rules look at. Below the field
stand the Verilog files of the project to tick, those with rules first. When a listed file uses a module that lies in another file, the line
below names this file, and one press adds it.

While a proof runs, the tab **Runs** says for how long and at which steps it is. It can take five minutes. The run log opens at its last line.

A formal check ends in one of four ways:

- **Proven for N steps**, or **Proven for all time** with induction. Below it stand your rules, what the proof took as true (`assume`) and your cover lines. "Not tested" beside a rule means that it holds, but the `if` around it never became true: allow more steps.
- **Rule broken.** The message names the file and line of the rule, and the check writes a waveform with the input that breaks it. Open it and follow the signals backwards.
- **Not decided.** The computer needs too long for so many steps. This is no failure of the design: "No mistake found in the first 17 steps. Not proven for more." The line below names the number of steps with which the proof comes to its end, and **Open the number of clock steps** leads to the field. A rule with a multiplication is the hardest; leave it out for once to get further.
- **Not checked.** The tool could not read or handle the design, or it left something out that could hide a fault. So nothing is known about the design. Correct the named line first. When a file of the circuit is missing on the list, the message names it. This also happens when two lines set one signal, with a delay such as `#20` (a proof knows no time), and with lines that a simulation and a chip do not understand in the same way: `=` and `<=` for one signal in one block, a signal that is missing behind `@` (write `always @*`), a register with both a set and a reset behind `@`, or a function that uses a signal that is not one of its inputs.

A step is one clock edge. When a design has more than one clock, uses both edges of its clock or makes a clock itself, the check finds that alone and says so above your rules. Then every clock ticks at its own time: take more steps than with one clock. Edges of several clocks at the same moment are one step. An asynchronous reset can change at any time in the proof, also between two clock edges; you need no setting for it.

A proof begins with the start values that your files give to registers and memories, and the result names them. In a chip they can have any value when the power comes, so give a register a reset. With more than one clock all bits of a crossing arrive at the same moment in the proof: it does not show that the crossing is safe. That is what **Clock / reset review** is for.

A design with a memory can be proven too, when the memory is small (16,384 bits at most). For a larger one, make the number of words a parameter and take a few words in the proof.

What the clock review and the draft found stands on their cards and with the run: one sentence for each point, what to do, and a link to the line. The points of the review stand in **Problems** too.

The clock review looks at every memory too, and says so. A memory of one clock and a table that is never written are fine. A memory that is written with one clock and read with another is always a point for you: it is right in a FIFO, where the pointers go over in Gray code through two registers in a row, and it is right when the memory stands still while it is read. Else words can be wrong. The review also names what it cannot read, for example a latch.

A reset may begin at any time, but it has to end in step with the clock. The review knows two registers in a row that see to that (all of them go into the reset at once, the first takes a constant over, and only the second reads the first) and says nothing about them. Any other register that is reset without its clock is a point: straight from a pin, from another clock, or by logic. The check in a chip build judges resets in the same way and names the registers.

A register without a reset is a point when other registers have one and nothing else sets it: its next value always comes from the old one, as in a counter that only counts on. In the simulation it stays unknown, in the chip it can begin with any value. Registers for data, and counters that start again by a signal, are no point. Neither is a design in which nothing has a reset.

When an output of the design shows the first of two registers in a row, both checks say so and name the output: take it from the second register.

The review asks for the clock of each input. When the design has one clock, it proposes that one. **Open clock settings** at that point leads to the place where you answer: the clock for an input that changes in step with it, **async** for a button or a switch.

What they do not say: a clean lint is no test. Formal checks prove only the rules you wrote. The clock review looks at the structure and is not the complete proof that a clock crossing is safe.

The example **FIFO Lab** has rules, a reference and steps to break and repair them.

## Timing paths

After a chip build, press **Explore timing paths**. The answer names the slowest path of the last build and the fastest one, each with the time that is spare or missing and the case in which it was timed,
for example *hot and slow, 125 °C, 1.08 V, typical wires*. A signal on the slowest path must not come too late, one on the fastest path must not come too early. **Show in the layout** opens the chip in OpenROAD with
the wires of the path marked, **Open the report** opens the report at the path. The numbers are those after the layout; when no build has got that far, the card says that they are an estimate. A build that was stopped or that failed counts as soon as its timing was finished, and the card says so. The build of one block and a candidate of an experiment do not count.

**Check the timing** on the same card needs no build. It makes the gates, times them and stops, which takes seconds for a small design. Its paths stand beside those of the last build and say **before layout**: an estimate without wires, which does not replace the build ([what it is worth](user-guide/ASIC_FLOW.md#check-the-timing-before-layout)). Any other run up to one step shows its times in the same place, with how far it got. When registers have no clock, a button beside **Check the timing** repairs it, for example **Create timing constraints**. When an accepted chip is too slow in one case, a box below its slowest path names the case and [three ways out](user-guide/ASIC_FLOW.md#accepted-and-still-too-slow-in-one-case).

**More reports** holds the other cases of the same build, the worst first. Unfold one and choose a line to open the report there. **Native timing cone** shows in OpenROAD everything that leads to the end of the path. **Highlight reported path nets** marks the wires of the path. Both are grey when the design or the settings of the build changed after it.

**Explore timing paths** only reads reports. It calculates nothing.

### All cases in one table

The tools time a chip in several cases: hot and cold, high and low voltage, fast and slow gates, short and long wires. The table has one row for each case, the slowest first. The button **All cases in one table** in the panel **ASIC flow** opens it too.

| Column | The question | What it shows |
| --- | --- | --- |
| Setup | Is the slowest signal early enough? | The time to spare, or how much it comes too late |
| Hold | Does the fastest signal stay long enough? | The time to spare, or how much it comes too early |
| Slew | How long does an edge take to rise or fall? | The number of pins over the limit, and the worst one with its value, its limit and how much is too much |
| Capacitance | How much load hangs on one output? | The same |
| Fanout | How many inputs hang on one output? | The same. When your timing file sets no limit, nothing is checked, and the page says that |

A **filled dot** means: a miss here makes the build fail. A **hollow dot** means: this is only analysed, a miss is a finding, and the build goes on. The sentence above the table says first what was missed where it counts and then what is only a finding, for example *Checked in 9 cases. Where a miss makes your build fail, nothing is missed: 3 cases for setup and all 9 for hold. Everywhere else a miss is only a finding: setup is missed in 3 cases.* The settings `SETUP_VIOLATION_CORNERS`, `HOLD_VIOLATION_CORNERS`, `MAX_SLEW_VIOLATION_CORNERS` and `MAX_CAP_VIOLATION_CORNERS` of LibreLane decide it, and `TIMING_VIOLATION_CORNERS` for each of them that is not set. No setting does it for the fanout. When one of them names a case that your build does not have, or takes cases out with a `!` in front, a line below the sentence says so: then LibreLane ends the build with an error, or setup or hold is not checked at all and the build is not accepted.

On a chip with pads the pins of the pads are counted apart, because the limits are made for the cells inside the chip. The table names the worst pin of the core, and says how many pins of pads are not counted.

The worst value of a column has the word **worst**. Choose a slack to open the report at that path, when that report is there. Choose a number of pins to go to [the wires behind them](#wires-over-a-limit). *Not recorded* means that the tools wrote no such number: that is not a pass. For slew and capacitance they write a value only for a pin that is over its limit.

### Wires over a limit

Ninety pins with too slow an edge are often seven wires, and only a wire can be repaired. This list has one row for each wire over the limit of the slew or the capacitance, the worst first: its name, the registers and inputs that it is made from, the cell that drives it, how many inputs it drives, and both values beside their limits. A name such as `_3104_` was given by the synthesis; the registers behind it are names of your source. The pins of a pad ring are not in the list: the limits are made for the cells inside the chip.

**Show in the layout** marks the wire in OpenROAD. **Find … in the source** opens the line that declares a register behind the wire; the button is missing when your source has no such line, or more than one. In Problems, **Show the wires** leads here.

Below the list stands which of the four repairs of the flow ran in this build and what each one says that it changed: buffers put in or taken out, gates with another size, copied gates, swapped inputs. *It ran, found 9 slow edges, and changed nothing* means: there was something to repair, and it is still there. *Not recorded* means that the step wrote no such number.

When an earlier build of the same chip has these numbers, the first sentence compares the two, for example *The repair changed little: 6 of 7 wires are still too slow.* It can also say *The repair helped* or *The repair made it worse*, with the worst edge or load before and now when that changed clearly. When no load inside the chip was too big before and one is now, the page always says so, however little it is over its limit, and then it never says that the repair helped. The same holds for the edges, for a slowest path that was in time before and is too late now, and for every other check that passed before and does not now, such as the antennas. When one thing got better and another one worse, when a repair was set to do less, or when something else was changed too, no such word fits, and the sentence begins with *Since the build before*. Each wire then says **there before** or **new**, and **What changed since the build before** lists the settings and files that differ. The synthesis can give its numbers anew from build to build. Then a wire is found again by the kind of its driving cell and by its registers, and the page says *probably*. When the limit itself is another one, the numbers of wires cannot be compared, and the page says that instead. The netlist does not name every wire, for example at a memory block. While such pins are over a limit, the page counts them and never says that a repair solved it. When there are more of them than before, or clearly fewer, it gives both numbers.

### Amplifiers on the slowest path

LibreLane lets one signal drive at most 10 inputs. A signal with more inputs gets amplifiers in between, often weak ones in a long chain, and each one costs time. When two or more of them stand on the slowest path of a SKY130 build, the finding **Setup timing** says how many, for example *On the slowest path, 6 of 14 parts are amplifiers.* **Allow more inputs** opens the setting `MAX_FANOUT_CONSTRAINT`. When your own timing file has a line `set_max_fanout`, that number counts and not the setting: then the button is **Open the timing file**. A timing file that NanoMuck writes after you changed the setting has your number.

The findings about slow edges and too much load name the same first step while the slowest path has this fault: more inputs, fewer amplifiers, and only then a look at single wires. After that build, a wire that is still far over its limit needs fewer inputs.

They also name it when at least half of the slow wires are driven by a gate that the tools put in only to share a signal, also when the slowest path does not have this fault. Then a small step comes first: 16 inputs. In one small SKY130 chip that alone removed all 22 slow pins. With 20 inputs the result was the same there, so the finding says that the step from 16 to 20 can be a build for nothing, and that you can also go to 40 at once. What a small step does to the loads was not measured. [Slow wires](user-guide/DESIGN_REPAIR.md#slow-wires) has the whole order.

What 40 inputs did in place of 10, measured once with SKY130 and a clock of 14 ns, in the slowest of the nine cases:

| Design | 10 inputs | 40 inputs | Pins with too slow an edge |
|---|---|---|---|
| PicoRV32 | 1.1 ns too late | 1.3 ns to spare | 3809, then 834 |
| FFT with 16 points | 3.7 ns too late | 2.4 ns too late | 2715, then 837 |

In a small CPU with pads the pins with too slow an edge went from 1670 to 709. The pins with too much load went from 25 to 6 in PicoRV32 and from 37 to 11 in the FFT, but in the CPU only from 141 to 135.

These builds ended with the timing after the layout, so the checks of the finished layout were not part of it. A path that is long because of its own logic gains little: there a slower clock or a register in the middle helps. Change one setting at a time, and compare.

## CACE: a circuit under many conditions

CACE runs one test bench again and again, with every combination of the conditions that you list: supply voltage, temperature, process corner, size of a part. A data sheet in the project, a `.yaml` file, says which
conditions and which limits. At the end CACE writes a summary that compares the results with these limits.

1. Make a project from the **RC low-pass** example. Its data sheet is `cace/rc_network.yaml`, with 12 combinations of resistor, capacitor and voltage.
2. Open the tab **Analog characterization** and press **Run CACE**.
3. Look at the table **Values of the data sheet** in the finished run. It has one line for each value that the data sheet asks for.

| Column | What it says |
|---|---|
| Limit | What the data sheet allows. When it has a typical target, CACE's number for it stands below, with the word whether CACE compared the two. CACE makes this number from all cases |
| Lowest, Highest | The two ends over all cases. When the data sheet has `calculation: average` or `calculation: median` for a limit, the mean or the median stands there |
| Typical | The case with the typical conditions of the data sheet. A line (–): the run has no such case, or no number for it |
| Worst case | The conditions of the case that is nearest to its limit, or farthest outside, and by how much |
| Result | **Inside**, **Outside**, **Not checked**, **Unclear**, **No limit** (nothing to compare with) or **No result** (a case or a script stopped) |

CACE says Pass also for a value that it did not compare. So the table says **Inside** only when CACE compared the value, or when the numbers show it. Otherwise the reason stands below the result:

- **Not checked**: the data sheet sets `fail: false` for a limit, or the value has only a typical target. For a limit that has to hold, take `fail: false` out of the data sheet and run CACE again. A typical target is only a number to look at. To check the value, give it a minimum and a maximum around the target, for example 2.5 and 3.5 for a target of 3, and run CACE again. Do not set `fail: true` for the target: then CACE wants exactly this number, and nearly every circuit misses it.
- **Unclear**: CACE says Pass, but a case is outside, or a case gave no value, or CACE gives no number, or the data sheet does not say if CACE compared the value. Press the value and look at its cases.

Press a value to see its cases, the worst first, or without a limit the highest first. Each has its three files: the conditions, the circuit and the numbers that ngspice wrote. **Outside** is always CACE's own Fail. CACE's table, `summary.md`, stands in the outputs, and so does `cases.json`
with the numbers of the table in the window. When CACE compares something else than single cases, for example a mean, or when a case gives a curve or a script makes the value, the table names no worst case. A run from before 0.6.0 has no such table: run CACE again.

Several cases run at the same time, as many as fit into the free memory of the computer (one needs about 450 MB). On Windows the Linux part takes at most half of all memory, or as much as `memory=` in the file `.wslconfig` allows. It is at most one case for two processors, and never more than eight. The log says how many, and what limits it. Close other large programs before a long run.

The **SKY130 Op-Amp** has a larger sheet: gain, bandwidth, phase margin and supply current under 45 conditions. On the developer's PC it took about 10 minutes, one case after the other.

CACE takes the models of the process in `analog.pdk`. A data sheet that names another process is refused, and a change of the process makes the old result **Out of date**. So does a change of the data sheet, of a schematic, symbol, SPICE file, script or data sheet in its folder, of the circuit that the data sheet names, or of a symbol, schematic or SPICE file that this circuit or a test bench uses. Such a file counts when it lies beside the sheet that names it, or when its path starts at the project folder. A part that only the library path in `xschemrc` finds is not watched: run CACE again after you change it. The circuit of the Monte Carlo run and the settings of the SPICE simulation do not count for it.

## Monte Carlo: parts that are not exact

Two resistors from one factory are never equal. **Monte Carlo** runs the circuit many times, each time with other random values, and counts how often the result stays inside your limits.

Fill it in under **Project settings**, **Statistical variation**. Each part that varies has a row with its name and its values, each measurement a row with the signal, what is read from it and the limits. The project file keeps
them under `monteCarlo`; **Edit as text** shows them as they stand there:

- `samples` (2 to 500) and `seed`. The same seed gives the same random values again, with the same models and tools.
- `variation`: `tolerance` varies the numbers that you name in `parameters`. `mismatch` uses the differences between neighbouring parts from the process kit, `process` the differences from one production run to the next, and
  `combined` both. The last three need a kit that has such models.
- `parameters`: each name needs its own line in the circuit, such as `.param rval=1k`, and `{rval}` where the value stands. A value lies around a middle (`normal`) or anywhere between two numbers (`uniform`).
- `measurements`: what is measured, with `minimum` and `maximum`. `statistic` is `final` (the last value), `minimum`, `maximum`, `mean` or `frequency` (in Hz, see [The frequency of a curve](user-guide/ANALOG_WORKBENCH.md#the-frequency-of-a-curve)). The whole run counts, or a part of it with `from` and `to`, or one point with `at`, as in
  [limits on curves](#limits-on-curves). The mean is weighted with time there and here.

What the kits offer:

| Kit | `mismatch` | `process` and `combined` |
| --- | --- | --- |
| SKY130 | yes | yes, only for the corner `tt`, and [only for some sizes](PDKS.md#random-variation) |
| GF180MCU | yes | yes, only for the corner `tt` |
| IHP SG13G2 | yes | no, the run is refused |
| IHP SG13CMOS5L | yes, only for devices whose line says `mm_ok=1` | no, the run is refused |

On 19 December 2026 these were tried with real runs: `mismatch` on all four kits, `process` and `combined` on GF180MCU. On SKY130 `process` and `combined` were tried on 25 December 2026 with ngspice alone. On GF180MCU and the two IHP kits only a pair of
transistors was tried ([what was run on each process](PDKS.md#evidence)).

Press **Run Monte Carlo**. The result shows the values of all samples as a picture, the mean, the spread, the lowest and the highest value, and how many passed. When all samples gave exactly the same values, the text below the picture says so: then nothing varied that you measure, and
the run says nothing about the spread. Choose the measurement above the picture: a sample can be inside the limits of one and outside those of another.

With the models of a kit most of the time goes into loading them, unless the analysis itself is long. From four samples on, NanoMuck therefore starts ngspice once for all samples: the first two run alone, and again in the common run. Only
when both give the same digits, and ngspice says no error there that it did not say before, the others are taken from there. A sample that does not end well in the common run runs alone, and so do all after it. The same holds when a
number that varies stands inside a `.subckt`: only its text can be changed, so each sample runs alone. The log says which way was taken. The folder of each sample keeps its circuit and its curves, and `together/simulation.cir` holds the common run. On the developer's PC on
26 December 2026, 6 samples with two SKY130 transistors took 104 seconds this way and 275 seconds one after the other, with the same values. With 100 samples the loading counts even less.

**The run fails when one sample misses its limits.** Run output then says how many did, and the pictures and values stay in Results, so you can look at what happened. *20 of 20 passed* means 20 samples, not that every chip will work. A
change in `monteCarlo`, in the kind of analysis or in the circuit makes the old result **Out of date**.

## Limits on curves

A circuit simulation draws a curve. Whether the curve is right, you must say. Limits do that: a run whose curve leaves them **fails**, like a digital test.

Open **Project settings**, **Analog simulation**, tick **Set: Limits on the curves** and press **Add a limit**. A limit has a name, a signal, what is read from the curve, and the lowest or the highest value that is allowed. For the circuit
taken from the layout the same stands under **Analog layout & extraction**. The project file keeps them as `checks` under `analog` and under `layout.postLayout`, and **Edit as text** shows them so. This is from the RC example:

```json
"checks": [
  { "name": "Output after one time constant", "signal": "v(out)", "at": "1m", "minimum": 0.625, "maximum": 0.639 },
  { "name": "Output at the end of the pulse", "signal": "v(out)", "at": "5m", "minimum": 0.990, "maximum": 0.9965 }
]
```

| Field | Meaning |
| --- | --- |
| `name` | What you read later in the result |
| `signal` | A voltage or current that the analysis records, for example `v(out)` or `i(vdd)` |
| `at` | One point: a time, or a voltage or frequency in the other analyses. SPICE numbers: `10u`, `1m`, `5meg` |
| `from`, `to`, `statistic` | Instead of `at`, a range: `mean`, `minimum`, `maximum`, `peakToPeak` or `frequency` (in Hz, only `transient`: [how it is counted](user-guide/ANALOG_WORKBENCH.md#the-frequency-of-a-curve)) |
| `minimum`, `maximum` | The limits. One of them is enough. In an AC sweep they are the plain size, not dB, although the plot shows dB: -3 dB is 0.708. The form shows the dB below the number |
| `analysis` | `transient` (if you write nothing), `dc` or `ac`. A limit counts only for this kind |

**Step by step**

1. Run the simulation once and look at the curve. Decide from your calculation, not from the curve, what is allowed.
2. Add the limit in the project settings and press **Validate & apply**. A row that is not complete says what is missing. You can also write it into the project file (`.nanomuck`): a spelling mistake is refused with a message that names the place.
3. Run SPICE again. **Run output** prints one line for each limit, with `PASS` or `FAIL`, the value and what is allowed.
4. **Run review**, view *checks*, shows the same as a list. The file `checks.json` of the run holds it too.
5. Change one limit so that it cannot be met, and see the run fail. Then change it back.

A run also fails, with or without limits, when the simulator stopped before the end, when it wrote no number at a point, or when it wrote a value of 1e30 or more, its sign for "no solution". Earlier such a run could look fine. The curves of a failed run stay
in Results, so you can look at what happened.

| What you see | What to do |
| --- | --- |
| **Not checked** | The limit belongs to another kind of analysis than the one that ran. The Overview then says *finished*, not *passed* |
| *outside the run* | The point lies after the end of the simulation, or outside the sweep. Make the simulation longer or the sweep wider |
| *is not one of the signals of this analysis* | Add the signal to the list of the analysis |
| *The simulator gave no number at …* | Look for a node without a path to ground, or a source that jumps too fast |
| *The simulation ended at …* | The simulator gave up. Its log says why. Often a node has no path to ground, or a source jumps too fast |

Monte Carlo and CACE have limits of their own and do not use these. [Test hot, cold, slow, fast](#test-hot-cold-slow-fast) uses exactly these limits, in every case.

## Test hot, cold, slow, fast

This card on the tab **Analog characterization** runs the circuit of **Run SPICE** in every corner of its process kit, at up to three temperatures and with a lower and a higher supply. For each limit
it names the case that is worst. It needs one limit on a curve and no other file. How to choose, what can be the supply, and how to read the result:
[Test the circuit hot, cold, slow and fast](user-guide/ANALOG_WORKBENCH.md#test-the-circuit-hot-cold-slow-and-fast).

## Signoff and handoff

Every factory or shuttle has its own list of checks. A project can describe them in `signoff`: the name of the target, the rules it follows, the checks that must be there and the command for each.

- **Review evidence** lists which of these checks have a recorded result. It runs nothing.
- **Run target checks** runs the commands. A check passes only when the command ends without an error, its output holds the expected words, and the files it must write are there and new.

A list without red is not an acceptance. The whole work before a chip is sent away also covers pads, power, antenna rules, density and the review of the operator. For the targets that NanoMuck knows, use their own windows: [Tiny
Tapeout](TINYTAPEOUT.md) and [wafer.space](WAFER_SPACE.md).

## Where the results are

Every run is in the tab **Runs**, in **Results** and in **History** of the Problems panel. For a chip build the tab **Runs** says first
what the checks found and the main numbers, then come the files; the timing reports are folded by case, for example *hot and slow, 125 °C, 4.5 V, slow wires*. Click a signal name in a curve with **Cross-probe** on to find it in the drawing and in the source
([Waveforms](user-guide/WAVEFORMS.md)).

People who work on NanoMuck itself can repeat the CACE and Monte Carlo runs with `scripts/verify-characterization.py`.
