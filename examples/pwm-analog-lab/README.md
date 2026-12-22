# PWM to Analog Lab

A digital circuit makes an analog voltage. Start with [GUIDE.md](GUIDE.md), which leads through every step.

## The circuit

| Part | What it is | Where |
| --- | --- | --- |
| PWM | 4-bit counter and a comparison, in SystemVerilog | `src/pwm4.sv` |
| Filter | 100 kΩ and 10 pF, ideal parts | `analog/pwm_rc_ota.cir` |
| Amplifier | Six SKY130 transistors, used as a follower | `analog/pwm_rc_ota.cir`, `layout/sky130_ota.mag` |

PWM stands for pulse-width modulation: the output is only ever 0 or 1, but the share of time at 1 can be
chosen. The filter keeps the average. The amplifier copies the average and can drive a load without
disturbing the filter.

The digital simulation writes down when `pwm_out` changes. The button **RTL → SPICE** puts exactly these times
into the circuit file. So the analog run sees the real signal of the RTL, not one that somebody drew by hand.

## The sums behind it

* **Mean:** duty / 16 × 1.8 V. With duty 8 that is 0.9 V.
* **Ripple:** one period is 16 clocks of 10 ns = 160 ns. The time constant is 100 kΩ × 10 pF = 1 µs. The filter
  output moves up and down by 1.8 V × 0.5 × 0.5 × 160 ns / 1 µs = 72 mV.
* **Settling:** the filter starts at 1.8 V, because the PWM is high during reset. After ten time constants
  only 0.04 mV of that is left. This is why the run lasts 10.24 µs and the limits look at the last
  640 ns, which are four whole periods.

## Where the limits come from

"Measured" are ngspice runs with the SKY130 models at 27 °C and 1.8 V. The mean over whole periods does not
depend on where the window starts.

| Quantity, 9.6 to 10.24 µs | Limit | Measured | Why this limit |
| --- | --- | --- | --- |
| Mean of the filter output | 0.882 to 0.918 V | 0.89996 V | 0.9 V ± 2 %. One step of duty is 12.5 % |
| Ripple of the filter output | 50 to 90 mV | 72.0 mV | 72 mV ± 25 %. Finds a wrong resistor, capacitor or clock |
| Mean of the amplifier output | 0.87 to 0.93 V | 0.8974 to 0.8980 V | The ±30 mV of the SKY130 Op-Amp lab |

The amplifier was measured with a slow, a typical and a fast process. The measured runs used a pulse of the same
width and period as the RTL. The circuit file now holds the edges of the RTL itself.

## Where the files come from

* `src/pwm4.sv` and the filter come from the example `pwm-analog-chip` in the source of NanoMuck. The reset here acts at the
  clock edge, and the bench runs 64 periods in place of 16.
* `layout/sky130_ota.mag` and `reference/sky130_ota.spice` are copies of the files in the **SKY130 Op-Amp** sample. Magic
  made the layout with the transistor generators of the SKY130 kit. The factory's rule file for KLayout found
  nothing in it.

## What this lab does not show

The digital part and the amplifier are two separate layouts, not one chip. The filter is not drawn. Nothing
runs back from the analog side to the digital side.
