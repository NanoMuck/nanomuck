# Accepted learning-demo scope

The project owner accepted the measured analog ripple as a documented demo
limitation on 2026-09-30. This is a PWM/filter/OTA integration teaching example,
not a precision DAC or a low-ripple voltage reference.

Recorded operating point: 1.8 V supply, 10 MHz digital clock, 625 kHz PWM at
half duty, 100 fF output load. Native extracted-capacitance simulations at
tt/ss/ff and -40/27/125 C measured 0.898–0.902 V mean output and 0.424–0.461 V
peak-to-peak ripple. Acceptance of this demo behavior is not qualification
outside those conditions and does not replace RC, timing, reliability or
shuttle submission checks. The PWM stimulus in these simulations is ideal;
they are not full transistor-level digital/analog co-simulation.

These numbers describe the earlier pre-protection characterization. The
antenna-protected layout has new extraction evidence; its current measured
values are in `extracted-performance.json`. Do not automatically transfer
the earlier numerical acceptance to a changed layout or extraction profile.
See `SIMULATOR_COMPATIBILITY.md` for the compatible simulator required by
the pinned PDK diode models.
