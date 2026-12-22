# Tapeout-readiness ledger

## Updated physical integration evidence

The actual routes in `layout/combined/routed.gds` passed all 15 official
Tiny Tapeout prechecks on the pinned target PDK. Netgen matched final-export
analog devices and top-level wiring uniquely, with the digital macro verified
separately by LibreLane. Physical-passive tt/ss/ff simulations succeeded.
See `layout/combined/README.md` and the hash-bound verification record.

On 2026-12-15 the private folder prefix in three evidence files
(`density.log`, `core-em-native.log` and `fullchip-pvt.json` in
`layout/combined`) was replaced and their fingerprints recomputed. No measured
value was changed and no tool was run again.

Full flattened LVS now matches uniquely against the RTL-derived powered
netlist plus published SKY130 cell circuits and independent analog reference.
The earlier extracted-capacitance simulations at tt/ss/ff and -40/27/125 C
averaged 0.898–0.902 V with 0.424–0.461 V peak-to-peak ripple at 625 kHz,
half duty and 100 fF load. The owner accepted that behavior as a learning
demo limitation on 2026-09-30 (see `layout/combined/DEMO_SPEC.md`), not as a
precision-DAC qualification. The protected-layout rerun supersedes those
numbers: use the current hash-bound `extracted-performance.json`, not this
historical measurement. Native distributed-resistance extraction now
completes with isolated Magic 8.3.684 and produces 168 resistance networks.
Seven added PDK diodes clear the full-chip antenna violations. The protected
layout passes flattened LVS, native DRC and all 15 official prechecks again.
The PDK metal clear-area density deck reports zero violations.

The full extracted transistor/RC circuit also completes a 6.4-us tt/27-C
functional simulation with worst specified pad RC. The PWM period is 1.6 us,
with valid logic levels and repeated cycles. This is recorded in
`fullchip-rc-performance.json`, with preserved CSV traces for IDE inspection.
Settled analog behavior over PVT and full-chip timing/reliability review
remain outside this short functional run.

This supersedes the historical placement-only state below. Full-chip PEX
performance/timing, final assembly density and power/reliability review, author
metadata, reservation and shuttle acceptance are not completed by these tests.

## Historical block-development ledger

This ledger is intentionally not a signoff certificate. A foundry or shuttle
must define the target die, padframe, rules, formats, and acceptance criteria
before anything can be called tapeout-ready.

| Gate | Current evidence | State |
| --- | --- | --- |
| Digital behavior | `pwm4_tb.sv` checks 128 high samples in 256 cycles | Passed on supplied RTL |
| Digital physical block | LibreLane produced SKY130 GDS, LEF, netlist, and timing reports with zero reported DRC violations on the supplied block | Passed on supplied RTL; rerun after edits |
| Digital-to-analog stimulus | The IDE's `RTL → SPICE` handoff copies actual VCD PWM edges into the analog bench | Passed on supplied bench |
| Analog behavior | ngspice runs PDK MOS OTA with PWM/RC inputs and numeric traces | Passed on supplied bench |
| OTA physical block | Magic DRC zero violations and Netgen LVS match for `sky130_ota.mag`; post-layout transient uses its extracted capacitances | Passed on supplied layout; rerun after edits |
| On-chip R and C | Native SKY130 filter/bias resistor and six-unit MIM capacitor layouts in `layout/passives/`: zero Magic DRC errors; Netgen device-level LVS matches without property errors | Block layouts verified; top wiring and physical-bench characterization still required |
| Shared physical top | `layout/combined/placement.gds` assembles all five real block instances inside the official boundary; zero Magic placement DRC errors | Placement implemented; top-level routing **missing** |
| Pads and power | No padframe, ESD, supply grid, analog isolation, or power intent | **Missing** |
| Whole-chip signoff | No full-chip DRC/LVS, parasitic extraction, timing, IR/EM, antenna, corners, or reliability checks | **Missing** |
| Submission package | Pinned official Tiny Tapeout SKY130 analog template and local preparation manifest available; no accepted shuttle reservation or verified final GDS | Preparation only; submission signoff **missing** |

The next physical milestone is to choose a shuttle, replace the ideal RC with
PDK device layouts, define a top-level floorplan and interfaces, merge the
digital and analog views, and run signoff on that assembled top—not merely
on its individual blocks. Preserve the generated reports and tool versions
for every check.

## Native passive generation

Run `layout/generate_passives.tcl` with native Magic, the installed
`sky130A.magicrc`, and `PDK_ROOT` set to the installed PDK root. It generates
real PDK `.mag`, `.gds`, and extracted `.spice` files, rejecting nonzero DRC.
Compare each extracted subcircuit with `reference/pdk_passives.spice` using
the installed SKY130 Netgen setup. Do not accept process exit status alone:
Netgen can return zero even when it reports property errors.

The capacitor exposes three terminal pairs, each connected to two physical
30-by-30-micron MIM devices. All pairs need intentional top-level wiring;
the generator does not pretend they are already one routed two-terminal macro.
The nominal resistor lengths are 109 and 132 microns. Their actual electrical
behavior must be checked with the PDK models, corners, and extracted parasitics.
The original learning bench retains its ideal R/C and current source; adding
these macro files does not silently change that bench or make it tapeout-ready.
