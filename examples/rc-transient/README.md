# RC low-pass

One resistor and one capacitor. Start with [GUIDE.md](GUIDE.md), which leads through every step.

## The circuit

A pulse from 0 V to 1 V drives a resistor R of 1 kΩ. A capacitor C of 1 µF sits between the output
and ground. The pulse stays high for 5 ms and repeats every 10 ms. The parts are ideal, so you need no
chip process for this lab.

## The sums behind it

* The time constant is R × C = 1000 Ω × 0.000001 F = 1 ms.
* After one time constant the output has covered 1 − 1/e = 63.2 % of the way. At 1 ms that is 0.632 V.
* After five time constants 1/e⁵ = 0.7 % of the way is left. At 5 ms that is 0.9933 V.
* The output then falls in the same way. At 9.99 ms, just before the next pulse, 0.0068 V is left.
* For a sine wave the output is at 0.707 of the input at 1 / (2π × R × C) = 159.15 Hz. That is −3 dB, and
  the output is 45 degrees late.

## Where the limits come from

| Limit | Sum | Measured | Why this width |
| --- | --- | --- | --- |
| Output at 1 ms: 0.625 to 0.639 V | 0.632 V | 0.6319 V | About ±1.1 %. A resistor that is 3 % wrong fails |
| Output at 5 ms: 0.990 to 0.9965 V | 0.9933 V | 0.9933 V | About half of what is still missing to 1 V |
| Output at 9.99 ms: 0 to 0.010 V | 0.0068 V | 0.0068 V | Falls below 10 mV, never below zero |
| Random parts, highest output: 0.98 to 1.01 V | 0.9879 to 0.9966 V | 0.98792 to 0.99662 V | Every one of the 20 samples must settle to 2 % |
| 12 conditions, output after 5 ms: 0.88 to 1.11 V | 0.888 to 1.097 V | 0.888 to 1.097 V | The input goes from 0.9 to 1.1 V, the output follows |

"Measured" is the result of ngspice runs of this sample in NanoMuck, read from the saved curves. The
random parts ran with the seed in the project file. The seed decides which values are drawn, so a
repeated run with the same seed and the same program versions gives the same numbers.

## Two files for one circuit

The schematic `schematic/rc_lowpass.sch` and the text file `analog/rc_lowpass.cir` describe the same
circuit. **Run SPICE** reads the schematic. **Run Monte Carlo** reads the text file, because it writes new
part values into it. If you change R or C, change both.

## What this lab does not show

Ideal parts have no noise, no temperature and no voltage limit. Random resistor values are not the
random differences between transistors; the **SKY130 Op-Amp** sample shows those.
