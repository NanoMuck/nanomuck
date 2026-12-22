# Power-on reset (POR) IP: qualification status

A custom pad-ring chip needs a defined reset while its supplies come up. Today the
Counter Chip Lab replaces this with a verified board requirement: the core supply must
be up no later than the I/O supply (see [BRINGUP_COUNTER_CHIP.md](BRINGUP_COUNTER_CHIP.md)).
This page records how far the candidate POR circuit has been qualified with real tools.

## Candidate

**`sky130_sw_ip__por`**, from efabless Chipalooza, licensed Apache-2.0, at commit `a6e726a`.

* It is bandgap-referenced, with a 3.3 V `porb_h` output.
* Caravel's `simple_por` is not usable: its checked-in layout is a tie cell into two Schmitt
  buffers, with no RC delay.

The IP uses cells from `sky130_fd_sc_ls`, which the managed runtime's PDK does not
include. So that the main PDK is never modified (long simulations read it), the same
pinned SKY130 revision (open_pdks `8afc8346`) was installed into a separate root with that
library added:

```bash
ciel enable --pdk-root /opt/siliconbench/pdks-por --pdk-family sky130 \
  -l sky130_fd_pr -l sky130_fd_io -l sky130_fd_sc_hd -l sky130_fd_sc_hvl -l sky130_fd_sc_ls \
  8afc8346a57fe1ab7934ba5a6056ea8b43078e71
PDK_ROOT=/opt/siliconbench/pdks-por bash scripts/qualify-por-ip.sh
```

## Results (2026-10-08)

**Upstream layout at `a6e726a`:**

| Check | Result |
| --- | --- |
| Magic DRC (`drc(full)`, upstream's own settings) | 0 errors |
| Extraction | 400 devices, identical to upstream's committed layout netlist: 84 nfet_01v8, 72 pfet_01v8, 49 pfet_01v8_hvt, 38 nfet_g5v0d10v5, 35 pfet_g5v0d10v5, 3 nfet_05v0_nvt, 47 MIM capacitors, 72 xhigh_po resistors |
| Netgen LVS against the schematic (hvl and ls cell libraries) | Circuits match uniquely |
| Foundry KLayout deck (`sky130A_mr.drc`: FEOL, BEOL, off-grid) | **3 violations of `cap2m.2b`** in `delayPulse_final`: metal4 that belongs to a MIM bottom plate sits 0.94 µm from another capacitor's bottom plate, and 1.2 µm is required. The deck reports each under two rule names, so it prints 6. Magic's rules have no equivalent check |

Upstream's committed DRC reports are for a different variant (`sky130_sw_ip__bgrref_por`),
so they do not cover this cell.

**NanoMuck layout fix** (`targets/ip/sky130_sw_ip__por/0001-cap2m-spacing.patch`; 18 lines
of `mag/delayPulse_final.mag`):

1. Under capacitor `..._4PHTN9_0`, the metal4 bus top edge is lowered by 0.26 µm across the
   plate's span plus 1.2 µm. The spacing becomes exactly 1.2 µm, and the bus stays 0.39 µm
   wide (minimum 0.3).
2. Under capacitor `XC4`, the via3 array of a met1–met4 via stack is cut from 0.68 to 0.35 µm
   tall. Its metal4 cover now ends 0.065 µm above the cut (rule m4.3), which puts it 1.405 µm
   from the plate. The connection keeps about half of its via3 cuts; the POR's currents are
   in the microamp range.
   * Magic treats a via area as also being metal3 and metal4, so removing via rows also
     removed metal3. That metal3 is restored explicitly; without it, Magic found 9 metal3
     width and spacing errors.
   * Moving `XC4` instead was tried and rejected: it disconnected its metal5 top-plate
     wire and LVS failed.

**After the fix:** Magic DRC **0**, extraction unchanged (same 400 devices), Netgen LVS
**Circuits match uniquely**, foundry KLayout deck **0 findings**.

```bash
git -C ~/sb-por checkout -B nanomuck a6e726a
git -C ~/sb-por am /path/to/nanomuck/targets/ip/sky130_sw_ip__por/0001-cap2m-spacing.patch
PDK_ROOT=/opt/siliconbench/pdks-por bash scripts/qualify-por-ip.sh
```

The fix should go upstream as well. Until the original authors or the foundry review it,
treat it as a NanoMuck change to third-party IP: the layout is DRC- and LVS-clean,
but the edit has not been through a foundry review.

## Power-up behaviour against the IP's own specification

Upstream's characterisation spec (`cace/sky130_ef_ip__bgrref_por.txt`, parameters
`Vreset1`–`Vreset4`) defines the release point as:

> **Vreset** = the 3.3 V supply `avdd` at the moment the reset output `por` crosses 0.9 V
> (rising). It must be **2.4 V (min) – 2.7 V (typ) – 3.0 V (max)** at tt/ss/ff and
> −40/27/85 °C.

`scripts/por-powerup.sh` runs upstream's `startup_sim` stimulus on the layout-extracted
netlist (after the DRC fix). In that stimulus `avdd` ramps to 3.3 V in 1 ms and `dvdd` to
1.8 V in 1.1 ms, both starting together. The sweep adds the sf/fs corners, 125 °C stress,
and 0.1 ms / 10 ms ramps. Each case takes a few minutes; forcing gear integration and a
small maximum step had made the same case take hours.

**Results, extracted netlist, 1 ms ramp. Vreset in volts; spec 2.4–3.0 V:**

| Corner | −40 °C | 27 °C | 85 °C | 125 °C (stress) |
| --- | --- | --- | --- | --- |
| tt | 2.42 ✓ | 2.61 ✓ | 2.96 ✓ | 3.21 ✗ |
| ss | 2.72 ✓ | 2.71 ✓ | **3.06 ✗** | no release in 1.5 ms |
| ff | **2.13 ✗** | 2.51 ✓ | 2.85 ✓ | 3.10 ✗ |
| sf | **1.82 ✗** | **1.82 ✗** | **1.82 ✗** | 1.82 ✗ |
| fs | 2.69 ✓ | 2.73 ✓ | **1.82 ✗** | no release in 1.5 ms |

Ramp sensitivity at tt and 27 °C:

| Ramp | Vreset |
| --- | --- |
| 10 ms | 2.61 V ✓ |
| 1 ms | 2.61 V ✓ |
| 0.1 ms | **1.82 V ✗** |

Every 1.82 V result is the same artefact: `por` crossed 0.9 V at 0.55 ms, exactly when `dvdd`
passed 0.9 V. The reset output followed the 1.8 V supply up from the start, instead of
staying low until `avdd` reached the threshold. In some of those cases, `por` and `porb`
also end in inconsistent states.

**Cross-check on upstream's schematic netlist.** The same benches on the designers' own
schematic netlist show the same pattern, which rules out an extraction artefact:

| Case | Schematic Vreset | Extracted Vreset |
| --- | --- | --- |
| tt, −40 °C | 2.40 V | 2.42 V |
| ff, −40 °C | 2.08 V | 2.13 V |
| fs, 85 °C | 3.08 V | 1.82 V |
| ss, 85 °C | 1.82 V | 3.06 V |
| tt, 27 °C | **1.82 V** | **2.61 V** |
| tt, 27 °C, 0.1 ms ramp | 1.82 V | 1.82 V |

Identical conditions land on different outcomes for the two netlists, which differ only in
node naming and splitting. The start-up is therefore marginal: it depends on the initial
state of the reset flip-flops, not on the supply threshold.

**Conclusion: the IP is layout-clean but does not meet its own Vreset specification
robustly.**
* It fails at ss/85 °C and ff/−40 °C.
* At the sf corners, at fs/85 °C and with fast ramps, it releases reset with the 1.8 V
  supply instead of the 3.3 V threshold.

It should not be integrated into a chip as-is. The likely fix is in the design: give the
delay-pulse flip-flops a defined state while `dvdd` ramps, for example by holding them in
reset from the comparator until `avdd` is valid. That needs a schematic change, new
layout, and a re-run of this sweep. These results should go to the IP's authors.

## What went wrong first, and why it matters

The first qualification ran Magic DRC, GDS export and extraction in **one** session, after
`addpath` calls for the standard-cell libraries. That session silently produced:

* a GDS with **no `urpm` (79/20) layer** on any of the 72 high-resistance poly resistors.
  KLayout then reported 576 `licon.1` errors on the resistor heads. On silicon, those
  resistors would have had the wrong sheet resistance, and the POR's delays would have
  been wrong.
* an extraction with **no HV nfets, native nfets or resistors**, so LVS failed.

Running each step in its own clean session, as upstream's scripts do, fixes both. The
same resistor cell exported on its own always had its `urpm` shape. The script now
checks extracted device counts and runs the foundry deck on the exported GDS, so this
kind of silent loss shows up.

## Remaining work before a chip can use it

1. ~~Fix the three `cap2m.2b` spacings~~ (done above).
2. ~~Simulate power-up across corners~~ (done above): **fails its own Vreset spec at
   several corners and with fast ramps.** Fix the start-up (design change) and re-run
   `scripts/por-powerup.sh`. Brown-out (supply dips) is not yet simulated.
3. Integrate it as a macro in the pad-ring chip:
   * power it from a 3.3 V domain strapped from the ring;
   * drive every pad's `ENABLE_H`/`HLD_H_N` from `porb_h`;
   * re-run the power-up check.
4. Prove full-chip LVS with the POR inside.
