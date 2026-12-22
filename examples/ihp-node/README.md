# IHP SG13G2 Node Lab

One small chip part and one inverter on IHP SG13G2. Start with [GUIDE.md](GUIDE.md), which leads through
every step.

## The two parts

| Part | Files | What you do with it |
| --- | --- | --- |
| Counter | `src`, `tb/counter_tb.sv`, `constraints` | Simulate it, then build its layout from finished cells |
| Inverter | `analog`, `layout`, `reference`, `tb/inverter.cir` | Simulate two transistors, check their layout, simulate what was drawn |

Both parts use the same process, but they are not connected. The cells of the counter are made of the same
1.2 V transistors as the inverter.

The inverter has one p transistor (1 µm wide) that pulls the output up and one n transistor (0.5 µm wide)
that pulls it down. Both gates are 0.13 µm long. The supply is 1.2 V, the load 10 fF.

## The sums behind it

* The p transistor is twice as wide as the n transistor, because holes move more slowly than electrons.
  Twice the width makes up for a part of that, not for all of it.
* Earlier ngspice runs of this inverter at the typical corner: the output moves between −0.021 and 1.228 V, it
  switches at 0.62 V, and it needs about 70 ps to follow the input.
* The output goes a little beyond the supply for a moment. The gate and the drain of a transistor lie side by
  side and act as a small capacitor, which pushes the output when the input moves.

## Where the limits come from

| Quantity | Limit | Why this limit |
| --- | --- | --- |
| Output at 4 ns, input high since 1.1 ns | 0 V ± 0.06 V | 5 % of the supply. 2.9 ns is more than 40 times the delay above |
| Output at 9 ns, input low since 5.2 ns | 1.2 V ± 0.06 V | The same 5 % |

There is no limit on the delay. The simulated values stand below.

## Where the names and sizes come from

| What | Source |
| --- | --- |
| `sg13_lv_nmos`, `sg13_lv_pmos` | The kit's device models; also `ihp-sg13g2/libs.tech/magic/ihp-sg13g2-extract.tech` of IHP-Open-PDK, commit `c4b8b4e` |
| Layer names in the layout | `libs.tech/magic/ihp-sg13g2.tech` of the same commit |
| Distances in the layout | `libs.tech/magic/ihp-sg13g2-drc.tech` and `libs.tech/klayout/python/sg13g2_pycell_lib/sg13g2_tech_mod.json` of the same commit, with IHP's own rule names |
| Cell and load in the timing file | `libs.tech/librelane/sg13g2_stdcell/config.tcl` of the same commit |

`layout/inverter.mag` is written by `layout/generate.py`. The rule behind each distance stands next to it in
that file.

## What was run, and what was not

Everything here was run on 19 December 2026 with the real tools, on one PC.

**The inverter.** Both limits were met in all five corners. The delay runs from half the supply at the input to
half the supply at the output:

| | Output falls | Output rises |
| --- | --- | --- |
| Typical (tt) | 70 ps | 65 ps |
| Fast (ff) | 61 ps | 55 ps |
| Slow (ss) | 83 ps | 77 ps |
| Slow n, fast p (sf) | 76 ps | 60 ps |
| Fast n, slow p (fs) | 65 ps | 71 ps |
| From the layout, with the capacitances of the wires (tt) | 72 ps | 67 ps |
| From the layout, with their resistances too (tt) | 73 ps | 67 ps |

**The layout.** Magic with its full rules and the foundry's 173 rules for KLayout found nothing. Netgen and KLayout both
found the same circuit: 2 devices, 4 nets and 4 pins. To see that the checks work, three mistakes were made on purpose:
a metal strip of 0.05 µm, a transistor of another width, and input and output swapped. Each one was found and named.

**The chip.** The counter passed its simulation on Verilator and on Icarus. The build was accepted and all 15 checks
passed. The worst setup slack of three corners is 13.4 ns of 20 ns, the worst hold slack 0.19 ns. The build took
2.5 minutes.

**The sister process SG13CMOS5L.** The same inverter was drawn with the name of that technology and went through the
same steps: no findings (327 rules), the same circuit in Netgen and KLayout, both limits met from the layout.

**Not done:** no limit on the delay, no run at another temperature or supply, and no measured chip.

## What this lab does not show

The inverter has no pads and no protection against static electricity. Two transistors say little about a
process: temperature, ageing and random differences are not part of this lab.
