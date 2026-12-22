# Counter Lab: the first circuit, from source to layout

Start with [GUIDE.md](GUIDE.md). It leads you step by step and says what you must see.

An 8-bit counter. While `enable` is 1 it adds one at every clock edge. While `rst_n` is 0 the next
clock edge sets it to 0. After 255 comes 0 again.

| File | What it is |
| --- | --- |
| [src/counter.sv](src/counter.sv) | The circuit: eight flip-flops and an adder |
| [tb/counter_tb.sv](tb/counter_tb.sv) | The testbench: a program that drives the circuit and checks every answer |
| [constraints/counter.sdc](constraints/counter.sdc) | The timing rules for the chip build, one comment for every line |

## What you can do with it

- Simulate it and look at the waveform.
- Let a tool read the source for suspicious code (lint).
- Break it on purpose, see the testbench catch it, and repair it.
- Build the chip layout on the open SKY130 process and read every check.

## Two choices worth a look

**The reset acts at the clock edge** (a synchronous reset). Many examples on the web
write `@(posedge clk or negedge rst_n)`: there the reset acts at once, at any moment. If such a
reset is released close to a clock edge, some flip-flops may start one edge later than others. Then
the chip needs extra parts that release it in step with the clock. This counter does not.

**The project has its own timing file.** Without one the build takes assumed values, and the
report marks that point for your review.

## One recorded build

Run with real tools on 19 December 2026, on a copy with this circuit and these timing rules: about
200 seconds, build accepted, all 15 checks `passed`, smallest setup slack 5.08 ns, smallest hold slack
0.117 ns. Slack is the time that is left over. Your numbers can differ a little.

The layout is one block of a chip, not a whole chip: it has no pads, no protection against static
electricity and no seal ring.
