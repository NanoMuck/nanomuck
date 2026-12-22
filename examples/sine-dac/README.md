# Sine DAC Lab

Digital numbers become a sine wave made of 16 voltage steps. Start with [GUIDE.md](GUIDE.md), which leads
through every step.

DAC stands for digital-to-analog converter.

## The circuit

| Part | What it is | Where |
| --- | --- | --- |
| Controller | Gives a new 4-bit number every 100 ns: first 0 to 15, then one sine wave | `src/sine_dac4.sv` |
| Switches | Four pairs of SKY130 transistors. Each connects one bit to 1.8 V or to ground | `analog/sine_dac.cir` |
| Ladder | 13 equal resistors of about 10 kΩ, SKY130 type `res_high_po_1p41` | `analog/sine_dac.cir` |
| Load | 1 pF | `analog/sine_dac.cir` |

Every bit feeds the ladder through two resistors in a row (2R). Between two bits sits one resistor (R). On its
way to the output the voltage of a bit is divided by two at every step. So bit 3 counts 8, bit 2 counts 4, bit
1 counts 2 and bit 0 counts 1. This works with one kind of resistor, and only the ratio matters, not the exact
value. Making exact ratios is much easier on a chip than making exact values.

A switch pair is an inverter: a 1 at its input gives 0 V. The controller therefore sends every bit upside down,
and the two inversions cancel. The names end in `_n` to remind you.

## The sums behind it

* **Step:** 1.8 V / 16 = 112.5 mV. Code 11 gives 11 × 112.5 mV = 1.2375 V.
* **Settling:** the ladder looks like one resistor of 10 kΩ from the output. With 1 pF that is a time constant of
  about 10 ns. A new number stays for 100 ns, so after 90 ns almost nothing of the old voltage is left.
* **Error of the switches:** a closed switch is not a wire. It measures 322 Ω (n type, to ground) or 745 Ω
  (p type, to 1.8 V), in a row with 20 kΩ. This makes the voltages a little too small, most at code 8.
* **Sine table:** 7.5 + 7.5 × sin(2π × k / 16), rounded: 8 10 13 14 15 14 13 10 8 5 2 1 0 1 2 5.

## Where the limits come from

The limit is the same for every number: its voltage ± half a step (56.25 mV). If a voltage leaves this range,
it is closer to a neighbour than to its own place, and the number cannot be read back.

"Measured" are ngspice runs with the SKY130 models at 1.8 V and 27 °C, at the end of each 100 ns.

| Code | 0 | 1 | 4 | 7 | 8 | 11 | 12 | 15 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Sum, V | 0 | 0.1125 | 0.4500 | 0.7875 | 0.9000 | 1.2375 | 1.3500 | 1.6875 |
| Measured, typical process, V | 0.0000 | 0.1119 | 0.4443 | 0.7841 | 0.8864 | 1.2268 | 1.3375 | 1.6813 |

The largest error over five kinds of process is 18.8 mV, at code 8. That is one third of the limit. The same 16
numbers also stayed within half a step at −40 and 125 °C with 1.62 and 1.98 V, if the step is counted from that
supply (supply / 16). The limits in the project file belong to 1.8 V.

Random parts use the same limits for the last value (code 5) and the highest value (code 15). In a run of
25 samples code 5 gave 0.5537 to 0.5596 V and code 15 gave 1.6803 to 1.6821 V.

## The layout

`layout/generate.py` writes `layout/sine_dac_ladder.mag`. It needs only Python. One function draws one resistor, and
the script calls it 13 times with equal distances. Equal parts in equal surroundings become equal resistors. The
rule behind a distance stands next to it in the script. Change a number, run the script, and check the layout again.

Both rule checks found nothing in this layout: Magic with its full rules, and the 256 rules for KLayout that the factory
gives. Netgen found the same circuit as in `reference/sine_dac_ladder.spice`. It counts two resistors in a row as one:
16 parts. With the circuit read back from the layout, all 21 limits were met again. Code 8 gave 0.8864 V with the
capacitances of the wires, and 0.8857 V with their resistances too.

## What this lab does not show

The controller and the ladder are two separate layouts, not one chip. A real converter has dummy resistors at both
ends of the row, a quiet supply of its own for the ladder, and an amplifier behind it. The output here can only
drive a small load.
