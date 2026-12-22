# Routed PWM mixed-signal teaching chip

Open `routed.gds` in native KLayout inside SiliconBench. It now contains actual
clock/reset, duty, PWM, RC filter, OTA feedback/output, bias and power routes,
plus 23 unused-output ground tieoffs inside the official 161 × 225.76um tile.
Seven native SKY130 diodes protect clock, reset, four duty inputs and the
filter node. Additional metal2 paths protect reset and duty[2] during metal3
etching. The complete revised layout passes native DRC, flattened LVS and
antenna checks. `density.lyrdb` has zero violations for the PDK's metal
clear-area density deck; final shuttle assembly fill remains a separate check.
All 15 pinned Tiny Tapeout prechecks passed using SKY130 revision
`0536d02d875c8f67dd7cca3902ac457e62f20005`; see `precheck-results.md`.

Final GDS extraction matches `reference/combined.spice` uniquely, without
property errors (`fullchip-lvs.log`). Analog devices and wiring are flattened;
the digital macro is a hierarchical boundary independently checked against
RTL-derived gates by LibreLane (`../digital/evidence/`). This is not flat
whole-chip transistor LVS in that particular report. The additional
`full-flat-lvs.log` **does** match the entire flattened chip against an
independent reference derived from the powered digital gates and published
SKY130 cell circuits (`reference/fullchip-golden.spice`). Native extraction
reported 3220 terminal warnings; matching follows the pinned PDK Netgen rules,
not a claim of warning-free extraction. Physical-passive tt/ss/ff model simulations also
succeeded (`physical-corners.json`), but are not full-chip PEX performance tests.

`extracted-performance.json` records nine actual top-layout capacitance and
coupling simulations: tt/ss/ff at -40/27/125 C, 1.8 V, 100 fF output load and
625 kHz ideal PWM drive. Read the current measurements from the report;
the protected-layout rerun supersedes the earlier 0.424–0.461 V ripple result.
See `DEMO_SPEC.md` for the historical acceptance scope. This is not
digital transistor co-simulation or distributed-resistance signoff.
`layout/extract_full_rc.tcl` now completes with isolated Magic 8.3.684,
revision `4f53bb3091d1e4a9b2009a58f157a8a4331d4c84`: 168 nets have resistance
networks in `fullchip-rc.spice`. `rc-extraction.log` records the native run.
The older bundled Magic 8.3.623 crashes on this extraction. Build the isolated
version with `runtime/linux/install-magic-rcx.sh` from the repository root,
after installing Tcl/Tk, Cairo and X11 development packages.
The verification scripts use ngspice 42 with the target PDK; see
`SIMULATOR_COMPATIBILITY.md` for the independently reproduced diode-model
incompatibility with ngspice 44. They do not modify PDK model parameters.

The native full-chip RC transient completed for 6.4 microseconds at tt,
27 C and 1.8 V, with 500-ohm/5-pF pad loads. Its PWM period is 1.600000 us
and all four functional smoke checks pass. The last-period output averages
0.969 V with 0.263 V ripple; the short startup run does not establish settled
analog performance. See `fullchip-rc-performance.json` for measurements and
limits. Its waveform and all nine analog corner waveforms are preserved in
`characterization/`; select a CSV in the IDE to plot it directly.

Reproduce the electrical evidence from the repository root with the
verification scripts, followed by `scripts/review-fullchip-rc.py` and
`scripts/preserve-chip-waveforms.py`, before recording verification.

Reproduce using native Magic: `layout/generate_passives.tcl`,
`layout/place_combined.tcl`; then native KLayout `tools/compose_placement.py`;
Magic `layout/route_combined.tcl`; KLayout composition with input routed.gds,
`tools/repair_rpm.py` and `tools/finalize_lef.py`. Extract using
`layout/extract_final.tcl`, compare `final.spice extracted_top` with
`reference/combined.spice tt_um_siliconbench_pwm` using native Netgen.
Use the exact target PDK root and its Magic/Netgen setup files.
GDS import preserves mask hints; extraction restores implicit p-substrate
inside resistor guard rings without changing the checked GDS masks.

For antenna protection, preserve the unprotected routed file as
`.siliconbench/unprotected.gds`, run `layout/generate_antenna_diode.tcl` and
`layout/protect_inputs.tcl`, then compose and repair `protected.gds` using
KLayout (`-rd input=layout/combined/protected.gds`). Run
`layout/check_protected.tcl` and compare its extracted circuit to
`reference/fullchip-golden.spice`. Promote it to `routed.gds` only after those
checks pass, then repeat final extraction and the official precheck.

Export with `tools/export_integrated.py`, run the official pinned precheck,
then `tools/record_verification.py`. Its source hashes invalidate evidence
after edits. The IDE's Prepare Tiny Tapeout workspace includes matching
GDS/LEF and reports and offers a native KLayout button.

Full-chip extracted performance/timing, final assembly density, power/reliability
review and actual shuttle reservation/acceptance remain required. Precheck
is not foundry signoff. Do not submit the historical placement.gds.

## Historical placement milestone (superseded by routed.gds)

Open `placement.gds` in native KLayout inside SiliconBench. It contains the
real SKY130 standard-cell PWM core, six-transistor OTA, two polysilicon
resistors, and six MIM capacitor units inside the official 1x2 boundary.
The complete hierarchical placement passed Magic DRC with zero errors.

The digital core was rebuilt with routing limited to metal 4 and a connected
single-layer metal-4 power grid. Its full LibreLane Classic run succeeded.
The core configuration is `../digital-core.json`. Native GDS and LEF are
in `../digital/`. Rebuild with native Magic `../place_combined.tcl`, then
native KLayout `tools/compose_placement.py` and `tools/check_placement.py`
from the project root. Finally run native Magic `layout/check_combined.tcl`.
The composition step preserves the original digital GDS masks and avoids a
Magic readonly stream-out scaling problem. `placement-check.json` records
all five block bounds against the exact official boundary.

This file is deliberately called **placement.gds**, not a submission GDS.
Top-level macro terminals and template pins are not wired. The disconnected
assembly cannot pass full-chip LVS. Zero geometric DRC errors do not imply
electrical connectivity or signoff. Do not submit this file to a shuttle.

Next required gates: macro terminal access and routing, supply connections,
unused-output tieoffs, full-chip reference/netlist LVS, extracted corner and
variation simulation, target prechecks, and shuttle acceptance.
