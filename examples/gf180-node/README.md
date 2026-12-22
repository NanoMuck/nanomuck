# GF180MCU Node Lab

One small chip part and one inverter on GF180MCU. Start with [GUIDE.md](GUIDE.md), which leads through
every step.

## The two parts

| Part | Files | What you do with it |
| --- | --- | --- |
| Counter | `src`, `tb/counter_tb.sv`, `constraints` | Simulate it, then build its layout from finished cells |
| Inverter | `analog`, `layout`, `reference`, `tb/inverter.cir` | Simulate two transistors, check their layout, simulate what was drawn |

Both parts use the same process, but they are not connected. The cells of the counter are timed for a 5 V
supply, the inverter uses the 3.3 V transistors.

The inverter has one p transistor (1 µm wide) that pulls the output up and one n transistor (0.5 µm wide)
that pulls it down. Both gates are 0.28 µm long. The supply is 3.3 V, the load 10 fF.

## The sums behind it

* The p transistor is twice as wide as the n transistor, because holes move more slowly than electrons.
  Twice the width makes up for a part of that, not for all of it.
* Earlier ngspice runs of this inverter at the typical corner: the output moves between −0.041 and 3.347 V, it
  switches at 1.52 V, and it needs about 90 ps to follow the input.
* The output goes a little beyond the supply for a moment. The gate and the drain of a transistor lie side by
  side and act as a small capacitor, which pushes the output when the input moves.

## Where the limits come from

| Quantity | Limit | Why this limit |
| --- | --- | --- |
| Output at 4 ns, input high since 1.1 ns | 0 V ± 0.165 V | 5 % of the supply. 2.9 ns is more than 30 times the delay above |
| Output at 9 ns, input low since 5.2 ns | 3.3 V ± 0.165 V | The same 5 % |

There is no limit on the delay. The simulated values stand below.

## Where the names and sizes come from

| What | Source |
| --- | --- |
| `nfet_03v3`, `pfet_03v3` and their smallest length | The kit's device models, and rule PL.2 of the foundry's rule files |
| Layer names in the layout | `gf180mcu/magic/gf180mcu.tech` of open_pdks, commit `5443591` |
| Distances in the layout | The foundry's rule files for KLayout that NanoMuck brings: wafer-space/gf180mcu, commit `ac7d869` |
| Cell and load in the timing file | `gf180mcu/openlane/gf180mcu_fd_sc_mcu7t5v0/config.tcl` of the same open_pdks commit |

`layout/inverter.mag` is written by `layout/generate.py`. The rule behind each distance stands next to it in
that file.

## What was run, and what was not

Everything here was run on 19 December 2026 with the real tools, on one PC.

**The inverter.** Both limits were met in all five corners. The delay runs from half the supply at the input to
half the supply at the output:

| | Output falls | Output rises |
| --- | --- | --- |
| Typical (tt) | 90 ps | 102 ps |
| Fast (ff) | 78 ps | 89 ps |
| Slow (ss) | 107 ps | 120 ps |
| Slow n, fast p (sf) | 101 ps | 93 ps |
| Fast n, slow p (fs) | 81 ps | 114 ps |
| From the layout, with the capacitances of the wires (tt) | 99 ps | 112 ps |
| From the layout, with their resistances too (tt) | 100 ps | 113 ps |

**The layout.** Magic with its full rules and the foundry's 651 rules for KLayout found nothing. Netgen found the same
circuit: 2 devices, 4 nets and 4 pins. To see that the checks work, three mistakes were made on purpose: a metal strip
of 0.05 µm, a transistor of another width, and input and output swapped. Each one was found and named.

**The chip.** The counter passed its simulation on Verilator and on Icarus. The build was accepted and all 15 checks
passed. The worst setup slack of nine corners is 13.2 ns of 25 ns, the worst hold slack 0.31 ns. The build took
3.5 minutes.

**Not done:** no limit on the delay, no run at another temperature or supply, and no measured chip.

## What this lab does not show

The inverter has no pads and no protection against static electricity. Two transistors say little about a
process: temperature, ageing and random differences are not part of this lab.
