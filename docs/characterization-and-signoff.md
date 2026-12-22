# Characterization, variation and signoff

One simulation shows that a design works once. The panel **Characterization & signoff** holds the checks that ask more: is the code clean, does a rule hold in every case, does the circuit work
with other voltages and with parts that are not exact, and what does the target of the chip demand.

**Open it:** search (Ctrl+Shift+P) for **Characterization & signoff**, or press **Verify & characterize** in the Overview.

On this page: [how the panel works](#how-the-panel-works), [digital checks](#digital-checks), [timing paths](#timing-paths), [CACE](#cace-a-circuit-under-many-conditions),
[Monte Carlo](#monte-carlo-parts-that-are-not-exact), [limits on curves](#limits-on-curves), [signoff](#signoff-and-handoff), [where the results are](#where-the-results-are).

## How the panel works

It has four tabs: **Digital checks**, **Analog characterization**, **Signoff & handoff** and **Runs**. Each check is a card that says what it finds and what it does not find. The mark on the card:

| Mark | What to do |
| --- | --- |
| **Ready** | Press the button. The run appears in the tab **Runs** |
| **Needs setup** | The project does not describe this check yet. **Set up in Project build settings** opens the right place |
| **Needs tools** | A tool does not answer. Open **Runtime setup**, then press **Check again** |
| **Needs a build** | Only for **Timing paths**: run **Build ASIC** first |

A finished run means that the tool came to its end. Open its report and read what it says.

## Digital checks

| Card and button | What it finds | What you need |
| --- | --- | --- |
| **RTL lint**, **Run lint** | Suspicious code: widths that do not fit, unused signals, missing cases | Verilog files. Start with this one |
| **Formal checks**, **Run formal checks** | Whether a rule that you wrote holds for *every* input, up to a number of clocks or without end (induction) | Rules written as `assert` in an extra module, named in the settings (`digitalVerification.formal`) |
| **Reference equivalence**, **Run equivalence** | Whether two descriptions always do the same | A second description of the same function (`digitalVerification.equivalence`) |
| **Clock / reset review**, **Run review** | Clocks, places where a signal changes from one clock to another, resets, possible synchronizers | Verilog files |
| **Draft constraints**, **Draft constraints** | Nothing. It writes a first timing file from your ports and your clock | Verilog files and a clock |

When a rule is broken, the message names its file and line, and the check writes a waveform with the input that breaks it. Open it and follow the signals backwards. "The tool stopped" means that the check could not run: correct the named line first.

What the clock review and the draft found stands on their cards and with the run: one sentence for each point, what to do, and a link to the line. The points of the review stand in **Problems** too.

What they do not say: a clean lint is no test. Formal checks prove only the rules you wrote. The clock review looks at the structure and is not the complete proof that a clock crossing is safe.

The example **FIFO Lab** has rules, a reference and steps to break and repair them.

## Timing paths

After a chip build, press **Explore timing paths**. The answer names the slowest path of the last build and the fastest one, each with the time that is spare or missing and the case in which it was timed,
for example *hot and slow, 125 °C, 1.08 V, typical wires*. A signal on the slowest path must not come too late, one on the fastest path must not come too early. **Show in the layout** opens the chip in OpenROAD with
the wires of the path marked, **Open the report** opens the report at the path. The numbers are those after the layout; when no build has got that far, the card says that they are an estimate. A build that was stopped or that failed counts as soon as its timing was finished, and the card says so. The build of one block, a candidate of an experiment and a run up to one step do not count.

**More reports** holds the other cases of the same build, the worst first. Unfold one and choose a line to open the report there. **Native timing cone** shows in OpenROAD everything that leads to the end of the path. **Highlight reported path nets** marks the wires of the path. Both are grey when the design or the settings of the build changed after it.

This card only reads reports. It calculates nothing.

## CACE: a circuit under many conditions

CACE runs one test bench again and again, with every combination of the conditions that you list: supply voltage, temperature, process corner, size of a part. A data sheet in the project, a `.yaml` file, says which
conditions and which limits. At the end CACE writes a summary that compares the results with these limits.

1. Make a project from the **RC low-pass** example. Its data sheet is `cace/rc_network.yaml`, with 12 combinations of resistor, capacitor and voltage.
2. Open the tab **Analog characterization** and press **Run CACE**.
3. Press **Show in Results** and open the summary that CACE wrote.

The **SKY130 Op-Amp** has a larger sheet: gain, bandwidth, phase margin and supply current under 45 conditions. On the developer's PC it took about 10 minutes.

CACE takes the models of the process in `analog.pdk`. A data sheet that names another process is refused, and a change of the process makes the old result **Out of date**.

## Monte Carlo: parts that are not exact

Two resistors from one factory are never equal. **Monte Carlo** runs the circuit many times, each time with other random values, and counts how often the result stays inside your limits.

Fill it in under **Project build settings**, **Statistical variation**. Each part that varies has a row with its name and its values, each measurement a row with the signal, what is read from it and the limits. The project file keeps
them under `monteCarlo`; **Edit as text** shows them as they stand there:

- `samples` (2 to 500) and `seed`. The same seed gives the same random values again, with the same models and tools.
- `variation`: `tolerance` varies the numbers that you name in `parameters`. `mismatch` uses the differences between neighbouring parts from the process kit, `process` the differences from one production run to the next, and
  `combined` both. The last three need a kit that has such models.
- `parameters`: each name needs its own line in the circuit, such as `.param rval=1k`, and `{rval}` where the value stands. A value lies around a middle (`normal`) or anywhere between two numbers (`uniform`).
- `measurements`: what is measured, with `minimum` and `maximum`. `statistic` is `final` (the last value), `minimum`, `maximum` or `mean`. The whole run counts, or a part of it with `from` and `to`, or one point with `at`, as in
  [limits on curves](#limits-on-curves). The mean is weighted with time there and here.

What the kits offer:

| Kit | `mismatch` | `process` and `combined` |
| --- | --- | --- |
| SKY130 | yes | yes |
| GF180MCU | yes | yes, only for the corner `tt` |
| IHP SG13G2 | yes | no, the run is refused |
| IHP SG13CMOS5L | yes, only for devices whose line says `mm_ok=1` | no, the run is refused |

On 19 December 2026 these were tried with real runs: `mismatch` on all four kits, `process` and `combined` on GF180MCU. On SKY130 no run with `process` or `combined` is on record. On GF180MCU and the two IHP kits only a pair of
transistors was tried ([what was run on each process](PDKS.md#evidence)).

Press **Run Monte Carlo**. The result shows the values of all samples as a picture, the mean, the spread, the lowest and the highest value, and how many passed. Choose the measurement above the picture: a sample can be inside the limits of one and outside those of another.

It takes a while. On the developer's PC on 19 December 2026, 20 samples of the RC example took 138 seconds and 25 samples of the Sine DAC Lab about 13 minutes.

**The run fails when one sample misses its limits.** Run output then says how many did, and the pictures and values stay in Results, so you can look at what happened. *20 of 20 passed* means 20 samples, not that every chip will work. A
change in `monteCarlo` makes the old result **Out of date**.

## Limits on curves

A circuit simulation draws a curve. Whether the curve is right, you must say. Limits do that: a run whose curve leaves them **fails**, like a digital test.

Open **Project build settings**, **Analog simulation**, tick **Override checks** and press **Add a limit**. A limit has a name, a signal, what is read from the curve, and the lowest or the highest value that is allowed. For the circuit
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
| `from`, `to`, `statistic` | Instead of `at`, a range: `mean`, `minimum`, `maximum` or `peakToPeak` |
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

Monte Carlo and CACE have limits of their own and do not use these.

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
