# Bring-up and test plan: Counter Chip Lab (custom SKY130 pad ring)

This plan covers the *physical* chip that the Counter Chip Lab describes: a counter core
inside a `sky130_ef_io` pad ring with a seal ring. Read it as a learning reference.

> **Fabrication route.** As of October 2026 the open SKY130 shuttles take either a Caravel
> user project or a Tiny Tapeout tile. Both supply their own pad ring. A custom pad ring
> like this one needs a dedicated die slot from a foundry or broker. For a first
> manufactured chip, use the [Tiny Tapeout target](TINYTAPEOUT.md).

## 1. What the build establishes, and what it does not

| Established by NanoMuck (reference run) | Not established |
| --- | --- |
| All 13 pads face the die edge (bond pads outward) | Foundry ESD and latch-up qualification |
| LVS match, routing/KLayout DRC clean, seal ring checked | Package and bond-wire models, SSO |
| Setup and hold met at LibreLane's corners | Whole-chip IR/EM signoff of the pad ring |
| Power-up behaviour of the pad configuration, simulated with the foundry I/O models | A power-on-reset circuit (none is used) |
| Metal fill verified (foundry deck with fill merged; PDK density deck) | Local (windowed) density rules |

## 2. Pinout

| Pad | Function | Cell | Direction / mode |
| --- | --- | --- | --- |
| `clk` | Core clock | gpiov2 | input (DM=001) |
| `rst_n` | Core reset, active low | gpiov2 | input |
| `enable` | Count enable | gpiov2 | input |
| `count0`–`count3` | Counter bits 0–3 | gpiov2 | push-pull output (DM=110) |
| `vccd` / `vssd` | Core supply 1.8 V / ground | lvc clamped | supply |
| `vddio` / `vssio` | I/O supply 3.3 V / ground | hvc clamped | supply |
| `vdda` / `vssa` | Ring analog rail 3.3 V / ground | hvc clamped | supply |

Exact pad positions are in `chip/generated/chip-plan.json` and the final DEF.

## 3. Test board

* **Supplies:**
  * VCCD at 1.8 V and VDDIO at 3.3 V, each from its own regulator with an enable pin;
  * VDDA at 3.3 V (it can share the VDDIO source through a ferrite bead);
  * each pad pair decoupled with 100 nF plus 1 µF close to the package, and 10 µF bulk per rail;
  * current-sense resistors (for example 1 Ω) in VCCD and VDDIO to measure supply current.
* **Supply order (verified requirement):** enable VCCD **no later than** VDDIO, and hold
  `rst_n` low until both rails are within tolerance. The foundry pad models show that
  without a power-on reset, the outputs are undefined while VDDIO is up and VCCD is not
  (`wafersmith-startup.json`). A supervisor such as an open-drain reset IC monitoring
  VCCD can drive `rst_n`. Sequence the regulators with VCCD's power-good signal gating
  VDDIO's enable.
* **Clock:** a 10 MHz oscillator or function generator into `clk` with 3.3 V levels, and a
  jumper to a slow manual clock for single-stepping.
* **Inputs:** `enable` from a switch with a pull-down, `rst_n` from the supervisor plus a
  push button.
* **Outputs:** `count0`–`count3` to LEDs through resistors, plus test points for a logic
  analyser. Each output drives about 5 pF in the timing model, and the build reports
  1.5–2.4 ns output edges into 5 pF; keep traces short.

## 4. Bring-up procedure

1. **Unpowered:** check for shorts between every supply pair and ground.
2. **Current-limited power-up:** set a bench supply limit (for example 20 mA per rail).
   Bring up VCCD, then VDDIO and VDDA, with `rst_n` held low. Record the supply currents
   with the clock stopped.
3. **Reset release:** with the clock running and `enable` low, release `rst_n`. The outputs
   must read 0.
4. **Function:** set `enable` high and check the outputs increment at f_clk: bit 0 toggles
   at f_clk/2 and bit 3 at f_clk/16.
5. **Frequency sweep:** raise the clock in steps towards the build's timing target
   (20 ns period; setup slack +3.35 ns at the ss corner, dominated by the modelled I/O
   budget) and note the first failure frequency at room temperature.
6. **Supply sweep:** vary VCCD between 1.62 and 1.98 V and repeat step 4 (the timing
   corners cover 1.60–1.95 V).
7. **Power-up order test (characterisation only):** on a sacrificial part, ramp VDDIO
   before VCCD and observe the outputs. They are expected to be undefined until VCCD is
   up, per the pad models.

## 5. Records to keep

For each test, record the board serial and part number, the supply voltages and currents,
the clock, the temperature, and the result. Attach the NanoMuck run bundle (build job
ID, `wafersmith-build-evidence.json`, tool versions, GDS hash) so a failure can be traced
to the exact layout.
