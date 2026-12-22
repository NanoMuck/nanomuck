# SKY130 Op-Amp

An amplifier with six transistors, from drawing to layout. Start with [GUIDE.md](GUIDE.md), which leads
through every step.

## The circuit

The amplifier compares two inputs, `VINP` and `VINM`, and moves the output `VOUT` until they are nearly
equal. In this lab the output goes straight back to `VINM`. The output then follows `VINP`; this is called
a follower.

| Part | Transistors | Size (width / length) | Job |
| --- | --- | --- | --- |
| Input pair | M1, M2 (n-type) | 2 / 0.5 µm | Share one current between two sides |
| Mirror | M3, M4 (p-type) | 4 / 0.5 µm | Copy the current of the left side to the right |
| Bias | M5, M6 (n-type) | 2 / 0.5 µm | Copy the 10 µA from outside into the input pair |

Supply 1.8 V, bias current 10 µA from outside, load 100 fF.

## The sums behind it

* **Supply current:** 10 µA in the bias branch and 10 µA in the input pair make 20 µA. The simulator says
  18.0 to 19.1 µA: M5 works with little voltage, so it copies a little less than 10 µA.
* **Speed:** at most 10 µA can charge 100 fF. That is 100 V per microsecond, so a step of 0.1 V needs at
  least 1 ns. The simulator needs 1.7 to 2.6 ns for the middle 60 % of the step, because the current gets
  smaller near the end.
* **Error of the follower:** with a gain of 72 (37 dB) the output keeps 1/73 of its distance from the point
  where both sides are balanced. That is about 4 mV at 1.0 V.
* **Input range:** M1 and M5 share the voltage between input and ground. With a low input both get little, and
  the error grows slowly, to 17 mV at 0.2 V. At the top M1 runs out of voltage: its
  drain stays at about 0.72 V, and its source rises with the input. At 1.4 V it has 0.15 V left, at 1.5 V only
  0.08 V, and it needs about 0.12 V. The error is 14 mV at 1.4 V, 30 mV at 1.5 V and 257 mV at 1.8 V.

## Where the limits come from

"Measured" are ngspice runs with the SKY130 models at 13 conditions: five kinds of process at 27 °C and
1.8 V, and slow and fast at −40 and 125 °C with 1.62 and 1.98 V.

| Quantity | Limit | Measured | Why this limit |
| --- | --- | --- | --- |
| Output at 59 ns, input 1.0 V | 0.97 to 1.03 V | 0.9913 to 1.0018 V | A gain of only 20 would leave about 14 mV, and 24 mV in the worst condition |
| Output at 109 ns, input 0.9 V | 0.87 to 0.93 V | 0.8935 to 0.9033 V | The same ±30 mV |
| Bias voltage v(IREF) | 0.6 to 0.95 V | 0.688 to 0.822 V | One transistor in its normal working range |
| Open-loop gain | at least 26 dB (20 times) | 35.2 to 38.8 dB | The same gain of 20 |
| Unity-gain frequency | at least 20 MHz | 85 to 127 MHz | Each input level lasts 50 ns |
| Phase margin | at least 60 degrees | 81 to 83 degrees | Usual value for a step without much overshoot |
| Supply current | 14 to 28 µA | 18.0 to 19.1 µA | 20 µA from the sum, −30 % and +40 % |
| Random parts, last output value | 0.87 to 0.93 V | 0.876 to 0.921 V in 25 samples | The same ±30 mV |

The wide limits are on purpose. They catch a broken amplifier, not a small difference between two
versions of a program.

## Where the files come from

The text files in `tb` and `reference` hold the same six transistors. `schematic/follower.sch` shows them with all
sources on one sheet. `cace/design/sky130_ota.sch` shows the amplifier alone. The layout has a section of its own below.

## How the layout was made

`layout/sky130_ota.mag` was made by the script `layout/generate.tcl` in Magic. No placement program chose the places: every place and every
wire is a number in this script. The numbers are units of Magic, and 200 units are 1 µm. The whole amplifier
is 37.9 µm wide and 47.4 µm high.

**1. Make two cells.** The generator of the SKY130 kit draws the transistors, not we: an n-type of 2.0 µm by 0.5 µm and a p-type
of 4.0 µm by 0.5 µm, each with a ring of contacts around it that holds the silicon below it at a fixed voltage.

**2. Place six cells.** The numbers are the middle of each cell.

| Row | Left | Right | Why there |
| --- | --- | --- | --- |
| Top, y = 6000 | M3 at x = 1500 | M4 at x = 5500 | The mirror is next to the supply. Both p-types stand at the same height |
| Middle, y = 2800 | M1 at x = 1500 | M2 at x = 5500 | The input pair stands below the mirror, so each half of the amplifier is one column with short wires |
| Bottom, y = 0 | M5 at x = 3500 | M6 at x = 7500 | M5 feeds both halves, so it stands in the middle between them. M6 is its mirror partner, beside it |

M1 and M2 must behave alike, and so must M3 and M4. Equal shapes, the same direction and the same height help with that. A
layout for a product would go further: it splits each transistor and mixes the parts, and it puts unused ones at the ends.

**3. Draw the wires.** Each wire is 80 units wide (0.4 µm). Where two wires cross, one of them is on another metal.

| Wire | Where | Joins |
| --- | --- | --- |
| `VDD` | metal2 bar at y = 8000 | the sources of M3 and M4, and the silicon below them |
| Gates of the mirror | metal2 at x = 1300, then metal3 at y = 7100 | the drains of M1 and M3 with the gates of M3 and M4. It crosses the wire from M3 to `VDD`, so it is on metal3 |
| `VOUT` | metal2 at x = 5300, branch at y = 4500 | the drains of M2 and M4 |
| Foot of the pair | metal2 at y = 2100, then x = 3300 | the sources of M1 and M2 with the drain of M5 |
| `IREF` | metal2 at y = 1000 | the gates of M5 and M6 with the drain of M6 |
| `VSS` | metal3 bar at y = -1400 | the sources of M5 and M6, and the silicon below all four n-types. It is on metal3, so that its branches can cross the wires on metal2 |

**4. Name the six pins.** Without names the comparison with the circuit would not know which wire is which.

**5. Count the broken rules and save.** The script prints `SB_DRC_FLAT=0`. The factory's rule file for KLayout found nothing either.

Step 13 of the [guide](GUIDE.md) changes one number and makes the layout again.

## What this lab does not show

A real op-amp has a second stage, a capacitor that keeps it stable, a bias circuit of its own and
protection at its pins. This lab measures no noise. The bias current comes from an ideal source.
