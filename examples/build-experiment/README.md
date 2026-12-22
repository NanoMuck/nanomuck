# Build Experiment Lab: compare build settings by numbers

Start with [GUIDE.md](GUIDE.md). It leads you step by step and says what you must see.

The circuit multiplies two pairs of signed numbers at every clock edge and adds both products to a
running sum: `acc = acc + a0*b0 + a1*b1`. This is the basic step of neural networks and filters.
It is large enough that the build settings change the result, and small enough for several builds in
a row.

| File | What it is |
| --- | --- |
| [src/dot2_mac.sv](src/dot2_mac.sv) | The circuit, in three stages: store the inputs, multiply, add |
| [tb/dot2_mac_tb.sv](tb/dot2_mac_tb.sv) | The testbench: four pairs of products and then a clear |
| [constraints/dot2_mac.sdc](constraints/dot2_mac.sdc) | The timing rules. The clock period in it follows the project |

## Three settings to compare

| Setting | What it changes | Values to try |
| --- | --- | --- |
| Core utilization | How tightly the cells are packed, and so the area | `35, 55` (the project has 45 %) |
| Clock period | How much time one stage has | `12, 20` ns (the project has 15 ns) |
| Synthesis strategy | Whether the tool looks for a small or for a fast circuit | `AREA 0, DELAY 2` |

The project has no fixed die area. With a fixed area the utilization would change nothing.

Two settings at once multiply the number of builds: two values of one and two of the other, plus the
project's own settings, are five builds. They run one after the other.

## Measured numbers

This is the experiment of the guide, run on 19 December 2026 with LibreLane 3.0.14 on SKY130A and the project's
clock of 15 ns. All three builds were accepted. Together they took about 8 minutes.

| Utilization | Core area | Cells packed | Standard cells | Worst setup slack | Design-rule errors / LVS errors |
| --- | --- | --- | --- | --- | --- |
| 35 % | 33,616 um2 | 42.7 % | 1,757 | 0.18 ns | 0 / 0 |
| 45 % (the project) | 26,133 um2 | 54.2 % | 1,638 | 0.16 ns | 0 / 0 |
| 55 % | 21,621 um2 | 65.3 % | 1,581 | 0.20 ns | 0 / 0 |

An older version of this circuit (its reset acted at once and it had no timing file of its own) was built with a 10 ns
clock. Those builds also finished with 0 design-rule errors, but the worst setup slack was between -1.41 and -1.55 ns.

Two lessons stand in these numbers. A tighter layout saves area but hardly changes the speed. And a
build can finish with a layout and without a single design-rule error although the circuit is too slow:
that is why the comparison shows the process, the timing and the checks apart from each other.

Slack is the time left over in a stage. A negative number means: too slow for this clock. It does not
grow evenly with the period, because with more time the tool picks smaller and slower cells.

Your numbers will differ. Compare them with each other, not with this table.

## Limits

The result is one block on SKY130, not a chip: no pads, no protection against static electricity and no
power supply of a whole chip. The timing numbers come from the build's own analysis.
