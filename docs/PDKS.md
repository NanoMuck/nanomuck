# Process nodes (open PDKs)

NanoMuck works with every open PDK that has a real fabrication route, and says what
it supports on each one. This page is the reference for that. A short form is
in the daemon registry (`daemon/nanomuckd/pdks.py`), served at `GET /api/v1/pdks`,
and shown in the IDE: search (Ctrl+Shift+P) for **Process nodes**. It answers first which one to take; **All details** in it shows what is
installed in your runtime. Where its words and this page differ, this page is newer.

> **Verified** means NanoMuck ran the step with real tools on that node and the
> result passed NanoMuck's checks. It does not mean a chip is ready to fabricate.
> Each shuttle has its own rules; see [Licensing, certification and trust](CERTIFICATION_AND_LICENSING.md).

## Summary

| Node | Process | Status | Can be fabricated through | PDK license |
| --- | --- | --- | --- | --- |
| **SkyWater SKY130** (`sky130A`) | 130 nm CMOS, 1.8 V core / 3.3 V I/O | verified | Tiny Tapeout SKY130 shuttles; ChipFoundry SKY130 shuttles | Apache-2.0 |
| **GlobalFoundries GF180MCU** (`gf180mcuD`) | 180 nm CMOS, 5 metals, 3.3/5 V | verified (digital, analog); layout experimental | wafer.space GF180MCU runs; Tiny Tapeout GF180 shuttles | Apache-2.0 |
| **IHP SG13G2** (`ihp-sg13g2`) | 130 nm SiGe BiCMOS, 1.2 V core / 3.3 V I/O, HBTs | verified (digital, analog); layout experimental | IHP open MPW runs | Apache-2.0 |
| **IHP SG13CMOS5L** (`ihp-sg13cmos5l`) | 130 nm CMOS, 5 metals, 1.2 V core / 3.3 V I/O (SG13 without the HBTs) | experimental: digital verified, circuits and layout experimental | Tiny Tapeout IHP shuttle TTIHP27a | Apache-2.0 |
| **ASAP7** (`asap7`) | 7 nm *predictive* FinFET | learning only | **none**: no foundry makes it | BSD-3-Clause |

Shuttle schedules change often. Check the operator's page before planning a tapeout.

## What works on each node, by domain

What stands behind each word is under [Evidence](#evidence). *Experimental* means that the step is there, and that less of it was tried.

| Domain | SKY130 | GF180MCU-D | IHP SG13G2 | IHP SG13CMOS5L |
| --- | --- | --- | --- | --- |
| **Digital: RTL → GDS** (LibreLane Classic, fail-closed acceptance) | verified | verified | verified | verified, with [its own LibreLane](#ihp-sg13cmos5l-its-own-librelane) |
| **Analog: SPICE** (ngspice, the kit's transistor models) | verified | verified; 17 kinds of device tried | verified; 13 kinds of device tried, [one reads too high](#ihp-sg13g2-the-resistor-rhigh-reads-11--too-high) | experimental; 12 kinds of device tried |
| **Corners** (slow, typical, fast transistors) | tt/ss/ff/sf/fs | tt/ss/ff/sf/fs; all other devices stay typical | as GF180MCU-D | set up as on GF180MCU-D; only the typical one was run |
| **Random variation** (Monte Carlo with the kit's own statistics) | mismatch; process spread and both together at `tt`, [only for some sizes](#random-variation) | mismatch, process spread, and both together | mismatch only; the others are refused | mismatch only, for devices whose line says `mm_ok=1`; the others are refused |
| **Layout** (all of Magic's design rules, the foundry's rules in KLayout, extraction, comparison with Netgen) | verified (op-amp, DAC ladder) | experimental: one inverter passed | experimental: one inverter passed; IHP's own comparison in KLayout runs too | experimental: one inverter passed, as on SG13G2 |
| **Curves from the layout** (C transient and RC transient) | verified (op-amp, DAC ladder) | experimental: one inverter | experimental: one inverter | experimental: one inverter |
| **Drawings** (Xschem with the kit's symbols) | verified | set up; not opened in the real program yet, and no drawing in the samples | as GF180MCU-D | as GF180MCU-D |
| **Mixed signal** (a digital and an analog part in one project) | verified (PWM to Analog Lab, Sine DAC Lab) | no sample | no sample; HBT and RF flows (openEMS, Palace) are not integrated | no sample |
| **Chip assembly** (pads, seal ring, fill, power-up check) | verified (`sky130_ef_io`, also with hardened blocks inside the core) | experimental: a whole chip in wafer.space's template (`gf180mcu_fd_io` ring) with its official precheck ([WAFER_SPACE.md](WAFER_SPACE.md)); the chip planner is SKY130-only | not yet: `sg13g2_io` exists, planner is SKY130-only | not yet: `sg13cmos5l_io` exists, planner is SKY130-only |
| **Submission target** | Tiny Tapeout ttsky26d profile | Tiny Tapeout ttgf26c profile; wafer.space Run 3 whole-chip profile | none (TTIHP27a takes SG13CMOS5L tiles) | Tiny Tapeout ttihp27a profile |

ASAP7 is not in this table. It is for learning only: it has a digital flow of its own, and no circuits, no layout checks and no pads
([ASAP7](#asap7-learning-only)).

### Evidence

Except where a section below says otherwise, all runs used the managed runtime (LibreLane 3.0.14, ngspice-44) through NanoMuck's
normal job path, not separate scripts. SG13CMOS5L uses the tools of its own LibreLane for builds and layout checks.

**19 December 2026, the samples of this version**, on one developer PC, from source and without the window. The limits are the ones in the
project files.

| What ran | SKY130 | GF180MCU-D | IHP SG13G2 | IHP SG13CMOS5L |
| --- | --- | --- | --- | --- |
| Chip builds, each accepted with every check passed | Counter, FIFO, Tiny8, Build Experiment, inference MAC | the counter of GF180MCU Node Lab | the counter of IHP SG13G2 Node Lab | Tiny Tapeout counter tile, UART tile and microcontroller |
| One device of each kind against a range that was written down before (from the maker's tables, or worked out from the model file) | not part of this series | 17 of 17 inside the expected range | 12 of 13; [`rhigh` is off](#ihp-sg13g2-the-resistor-rhigh-reads-11--too-high) | 12 of 12 |
| Two transistors drawn alike, 12 samples with *mismatch*: spread of their difference (sigma) | not part of this series | 7.12 mV | 4.7 to 5.3 mV (both IHP nodes) | 4.7 to 5.3 mV (both IHP nodes) |
| *Process* spread: both move together | not run | sigma 31.4 mV, difference 0 | refused, with the reason | refused, with the reason |
| Both kinds of spread together | not run | 31.8 mV, difference 6.77 mV | refused, with the reason | refused, with the reason |
| Layout: Magic with all rules, then the foundry's rules in KLayout | 0 and 0 findings (256 rules): op-amp, PWM amplifier, DAC ladder | 0 and 0 findings (651 rules): inverter | 0 and 0 findings (173 rules): inverter | 0 and 0 findings (327 rules): the inverter of the SG13G2 lab |
| Layout against the circuit | match: op-amp and PWM amplifier 6 devices, 8 nets, 6 pins; DAC ladder 16, 14, 7 | match: 2 devices, 4 nets, 4 pins | the same, in Netgen and in KLayout | the same, in Netgen and in KLayout |
| C transient and RC transient of the layout, typical corner | all limits met | all limits met | all limits met | all limits met |

The same seed gives the same random samples. On SG13CMOS5L a mismatch run is refused when no device says `mm_ok=1`.

The two chip builds:

| Node | Clock | Worst setup slack | Worst hold slack | Area of the cells | Time |
| --- | --- | --- | --- | --- | --- |
| GF180MCU-D | 25 ns | 13.233 ns (`max_ss_125C_4v50`, worst of 9 corners) | 0.306 ns (`min_ff_n40C_5v50`) | 2,283 µm² | 213 s |
| IHP SG13G2 | 20 ns | 13.363 ns (`nom_slow_1p08V_125C`, worst of 3 corners) | 0.186 ns (`nom_fast_1p32V_m40C`) | 1,159 µm² | 147 s |

The inverters of the two node labs met their limits at all five corners. The delay runs from half the supply at the input to half
the supply at the output (output falls / output rises, in ps):

| Node | tt | ff | ss | sf | fs | From the layout, C (tt) | From the layout, RC (tt) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| GF180MCU-D | 90 / 102 | 78 / 89 | 107 / 120 | 101 / 93 | 81 / 114 | 99 / 112 | 100 / 113 |
| IHP SG13G2 | 70 / 65 | 61 / 55 | 83 / 77 | 76 / 60 | 65 / 71 | 72 / 67 | 73 / 67 |
| IHP SG13CMOS5L | not measured | not run | not run | not run | not run | 72 / 67 | 72 / 67 |

Then mistakes were put into both inverters on purpose, to see that the checks find them:

| Mistake | Who found it |
| --- | --- |
| A metal strip of 0.05 µm, which is too thin | Magic and the foundry's rules in KLayout, each with the name of the rule |
| A transistor of 1.2 µm in the circuit and 1.0 µm in the layout | Netgen; on SG13G2 KLayout too |
| Input and output swapped in the circuit | Netgen; on SG13G2 KLayout too |

Pins are compared by their names. So another order of the pins in the `.subckt` line is no mistake, and the check passes.
The runs after the layout (**C transient**, **RC transient**) give the circuit from the drawing the order of the reference circuit in the
project, because a bench connects the pins by position. A reference from a cell library of the kit has no such order in the project: there the
bench is written in the order of the drawing.

On SKY130 a wire that is too thin was put into a copy of a layout: the foundry's rules named it.

**GF180MCU in the real Magic window, 22 December 2026, Magic 8.3.660:** the window opens a drawing and takes mouse and keys. A 1k poly
resistor, a MIM capacitor and a typed mask hint were put in; the marks of the resistor, the capacitor and the hint were in the saved files. The
layout check and **RC transient** of the GF180MCU Node Lab passed with it.

**Not tried yet:** opening a drawing or a layout in the real windows of Xschem and KLayout with the files of GF180MCU, or of any of the three with
an IHP kit. The files they start with were looked for in all four kits and are there.

**October 2026, the two node labs as they were then.** The counter had an older reset and no timing file of its own. All 12 acceptance checks
passed, with 0 findings in each of routing DRC, PDN, GDS XOR, Magic DRC, KLayout DRC, illegal overlaps,
LVS, antenna, max slew and max capacitance.

| Node | Clock | Worst setup slack | Worst hold slack |
| --- | --- | --- | --- |
| GF180MCU-D | 25 ns | 16.375 ns (`max_tt_025C_5v00`) | 0.261 ns (`min_ff_n40C_5v50`) |
| IHP SG13G2 | 20 ns | 14.475 ns (`nom_typ_1p20V_25C`) | 0.182 ns (`nom_fast_1p32V_m40C`) |

The CMOS inverter on each node's own transistor models, through the product
ngspice adapter, ran at all five corners:

| Node | VDD | Devices | Output swing (tt) |
| --- | --- | --- | --- |
| SKY130 | 1.8 V | `sky130_fd_pr__pfet_01v8` / `nfet_01v8` | −0.045 → 1.895 V |
| GF180MCU-D | 3.3 V | `pfet_03v3` / `nfet_03v3`, L = 0.28 µm | −0.041 → 3.347 V |
| IHP SG13G2 | 1.2 V | `sg13_lv_pmos` / `sg13_lv_nmos` (PSP103), L = 0.13 µm | −0.021 → 1.228 V |

A separate DC sweep gave switching points of 0.87 V (SKY130), 1.52 V (GF180) and
0.62 V (IHP), and 50 % propagation delays into 10 fF of 66 ps, 90 ps and 70 ps.

## Using a node

1. Create a project from **Process nodes** in the template list (*GF180MCU Node Lab* or
   *IHP SG13G2 Node Lab*). Or choose **Create new project** and then the **Chip process**; a process that is not installed cannot be
   chosen. In an existing project set `asic.pdk` / `asic.scl` and `analog.pdk`, and `layout.pdk` for a Magic drawing: an empty drawing
   changes with it, one with shapes stays as it is.
2. **Build ASIC** (search with Ctrl+Shift+P, or the arrow of the run button) runs LibreLane with that PDK and its standard cells. The same
   fail-closed acceptance applies on every node.
3. **Run SPICE** loads the node's models for the selected corner.
   NanoMuck maps the generic corners (`tt`, `ss`, `ff`, `sf`, `fs`) to the PDK's own
   section names. For example, GF180 `tt` maps to `typical` and IHP `ss` maps to `mos_ss`.
4. **DRC + Extract + LVS**, **C transient** and **RC transient** check a layout with the files of the process in `layout.pdk`. A layout
   that was drawn for another process is refused.

Magic, Xschem and KLayout open a project with the files of its process. A file of a chip build opens with the process it was built for.

| Node | `asic.scl` choices | Files with the models |
| --- | --- | --- |
| `sky130A` | `sky130_fd_sc_hd`, `sky130_fd_sc_hvl` | `libs.tech/ngspice/sky130.lib.spice` + PDK `spinit` |
| `gf180mcuD` | `gf180mcu_fd_sc_mcu7t5v0`, `gf180mcu_fd_sc_mcu9t5v0` | `design.ngspice`, `sm141064.ngspice`, `smbb000149.ngspice` (10 V transistors) |
| `ihp-sg13g2` | `sg13g2_stdcell` | `cornerMOSlv.lib`, `cornerMOShv.lib`, `cornerRES.lib`, `cornerCAP.lib`, `cornerHBT.lib`, `cornerDIO.lib` in `libs.tech/ngspice/models` + PDK `.spiceinit` |
| `ihp-sg13cmos5l` | `sg13cmos5l_stdcell` | `cornerMOSlv.lib`, `cornerMOShv.lib`, `cornerRES.lib`, `cornerCAP.lib`, `cornerMOSCAP.lib`, `cornerPNP.lib`, `cornerDIO.lib` in the same folder + PDK `.spiceinit` |

On GF180MCU and the two IHP nodes the corner sets the transistors. Resistors, capacitors, bipolars and diodes stay typical. The bond pad of
SG13G2 is not loaded.

**The mixed corners `sf` and `fs` mean the opposite on SKY130.** One kind of transistor is fast there and the other one slow, but the kits do not agree which:

| Kit | `sf` | `fs` | How it is known |
| --- | --- | --- | --- |
| SKY130 | **fast n**, slow p | slow n, **fast p** | current of one transistor each (W 2, L 0.15) at `tt`, `sf` and `fs`: n 1030, 1170 and 891 µA, p 403, 276 and 531 µA |
| GF180MCU | slow n, **fast p** | **fast n**, slow p | currents of one transistor each |
| IHP SG13G2 and SG13CMOS5L | slow n, **fast p** | **fast n**, slow p | read in the kit's file; the delays of the SG13G2 inverter [above](#evidence) agree with it |

The menu *PDK corner* shows this for the process of your project.

The `.spiceinit` of the IHP kits loads compiled models. They must be there before the first circuit simulation; the next section says how.

### Random variation

`monteCarlo.variation` in the project file says what is random ([Monte Carlo](characterization-and-signoff.md#monte-carlo-parts-that-are-not-exact)).

* **SG13CMOS5L, `mm_ok=1`.** Transistors and resistors vary there only when their own line says so. Without it every sample would be equal and the circuit
  would look perfect, so the run is refused. One device with the mark is enough to start.
* **SG13G2, process spread is refused.** We read the kit's file for it and found a missing comma at this revision. Nobody has loaded it. On SG13CMOS5L it is refused
  because nobody has tried it.
* **SG13G2, resistors.** In the files of this revision the mismatch of a resistor is drawn around +1 sigma, not around 0, so its mean moves too. This was read, not measured.
* **GF180MCU and SKY130.** Process spread works at the corner `tt` only.
* **SKY130, process spread.** It stands in a section of its own in the kit's file, `mc`. With it the currents of `nfet_01v8` and `pfet_01v8` spread from sample to sample. Up to 0.5.0-rc.9 NanoMuck loaded the
  section `tt`, where the switch for this spread changes nothing: every sample of `process` was the same. **Repeat the runs with `process` and with `combined`.**
* **SKY130, only some sizes.** The section `mc` has one model for each size that was measured, where the usual corners have ranges. The run stops at any other size and names the transistor. For `nfet_01v8`, `pfet_01v8`,
  `pfet_01v8_hvt`, `nfet_01v8_lvt`, `pfet_01v8_lvt`, `nfet_g5v0d10v5` and `pfet_g5v0d10v5` these are there: **w 1, 3, 5 and 7 (the width of one finger) with l 0.5 and with l 1**; the first four also with l 0.15. Many more
  stand in the files `sky130_fd_pr__<name>.pm3.spice` of the kit. `mismatch` and the five corners work for every size. These parts load, too: `res_high_po_0p35`, `res_xhigh_po_0p35`, `res_generic_po`,
  `pnp_05v5_W3p40L3p40` and `cap_mim_m3_1`.

These SKY130 runs were made on 25 December 2026 with ngspice and the kit alone, not through the window.

## Installing GF180MCU and IHP SG13G2

The managed runtime installs SKY130 by default. The other nodes are optional, because they are large downloads:

| Node | Download | In bytes |
| --- | --- | --- |
| GF180MCU | 583 MB, 6 files | 582,675,326 |
| IHP SG13G2 | 407 MB, 5 files | 406,563,614 |
| The compiler for IHP's models (OpenVAF) and its library (`libllvm18`) | 27 MB and about 28 MB | once for both IHP nodes |

Unpacked they need more room on the disk; how much was not written down.

**NanoMuck has no button for this.** The script that does it comes with the program. Stop all runs. Then open **Windows PowerShell** from the Windows
Start menu, copy these lines and press Enter. Leave out the last or the second line if you want only one kit:

```powershell
cd "$env:LOCALAPPDATA\NanoMuck\runtime\linux"
wsl -d NanoMuck -u root -- bash ./install-pdk-nodes.sh gf180mcu
wsl -d NanoMuck -u root -- bash ./install-pdk-nodes.sh ihp-sg13g2
```

* If you chose another folder in the installer, write that folder in the first line. WSL starts in the folder you are in, so the first line is needed.
* If you used the program under an earlier name, `wsl --list` shows `Wafersmith` or `SiliconBench` and no `NanoMuck`: then write that name after `-d`
  in all commands of this page.
* Afterwards open **Process nodes**, then **All details**, and press **Refresh**: the kit must read *yes, pinned*.

This way of starting the script was not tried on an installed PC yet. From a copy of the source code the script is `runtime/linux/install-pdk-nodes.sh`;
without a name behind it, it installs both.

It is safe to run again: what is there is not downloaded a second time. It does four things:

1. It says the name, the source and the size of each download, gets the files from the releases of `fossi-foundation/ciel-releases` on GitHub, and
   checks each file against a recorded SHA-256 before it unpacks it. A file with another sum is deleted. This shows that a file did not change, not
   that the kit is free of errors. If no `zstd` is there to unpack the files, the script installs it from Ubuntu (1 MB).
2. It enables the PDK with `ciel`, at the exact revision in LibreLane's `pdk_hashes.yaml`. If LibreLane asks for another revision than the
   script knows, it stops before it downloads that kit:

   | Family | Revision |
   | --- | --- |
   | sky130 | `8afc8346a57f` |
   | gf180mcu | `54435919abff` |
   | ihp-sg13g2 | `c4b8b4e5e7a0` |

   The **Process nodes** panel reports whether the installed revision matches the pin.
3. For IHP, it downloads **OpenVAF-reloaded** `v24.0.2mob`, checks its SHA-256
   (`b12b7b17…3110`) and installs `libllvm18` from Ubuntu, which OpenVAF needs.
4. It compiles IHP's Verilog-A device models (`psp103`, `psp103_nqs`, `r3_cmc`, `mosvar`)
   into `libs.tech/ngspice/osdi/`.

On 19 December 2026 it installed both nodes on the developer PC. Every SHA-256 was right, and every file that NanoMuck names for circuits, layouts and
drawings was found in all four kits. A download that breaks off and a file with a wrong sum were tried with stand-ins only.

## IHP SG13CMOS5L: its own LibreLane

IHP added this process to its open PDK in 2026, and Tiny Tapeout uses it for the shuttle
TTIHP27a. It needs a newer LibreLane than the runtime's 3.0.14, so NanoMuck builds it with
LibreLane 3.1.0rc1 in its own environment, with its own PDK folder. You do not install anything by
hand: **the first build downloads both** (about 1.7 GB, 6.5 GB on disk). **Process nodes** says
*Not downloaded yet* until then.

**For circuit simulation** compile the kit's models once, after the first build. In the folder of the script, as above:

```powershell
wsl -d NanoMuck -u root -- bash ./install-pdk-nodes.sh osdi ihp-sg13cmos5l
```

This compiles six models (the four of SG13G2, `cap_cmomi` and `cap_cmomf`). It downloads the compiler if it is not there yet. Digital builds do not need this step.

| Item | Pin |
| --- | --- |
| LibreLane | 3.1.0rc1, commit `ad205bb27222391ad14740d71046f26e6fab5535`, with the hash of its source |
| PDK | IHP-Open-PDK `e73adb4045731ddec21634146d536380057f6a26` (ciel family `ihp-sg13`) |
| Folder | `/opt/siliconbench/pdks-ll/e73adb404573`, apart from `/opt/siliconbench/pdks` |

Hardened blocks (macros) are not supported on this node. The real build and its limits are in
[TINYTAPEOUT.md](TINYTAPEOUT.md#ihp-sg13cmos5l-profile-ttihp27a). IHP calls this PDK a preview and
does not recommend it for production.

## What to know about the kits

### IHP SG13G2: the resistor rhigh reads 11 % too high

At the pinned revision the kit takes 0.04 µm off the width of this resistor twice: `weff=w-0.04e-6` and `xw=-0.04`, both in
`resistors_mod.lib`. At a width of 0.5 µm it came out at 33.3 kΩ instead of 29.9 kΩ. The narrower the resistor, the larger the error. A
newer revision of IHP's kit (`e73adb4`, the one of SG13CMOS5L) takes it off once and gives 29.9 kΩ.

NanoMuck does not change the kit. If your circuit on SG13G2 uses `rhigh`, do not trust its simulated value; the other 12 kinds of device that were tried were
inside their range.

### Gaps closed while integrating each node

**GF180MCU: no KLayout DRC deck.** The ciel release of GF180MCU ships no KLayout DRC
runset, so LibreLane's KLayout DRC step had nothing to run. A build that skipped it
would fail NanoMuck's acceptance, because the check would be missing.

NanoMuck now pins the foundry DRC deck from
[wafer-space/gf180mcu](https://github.com/wafer-space/gf180mcu) (Apache-2.0) at commit
`ac7d8696de96`, in `targets/pdks/gf180mcu/klayout-drc/` with a SHA-256 manifest. On each
GF180 build it:

- checks every file against the manifest;
- copies the deck into the run;
- sets `KLAYOUT_DRC_RUNSET` and `KLAYOUT_DRC_DEFINES` for 5 metals, an 11 kÅ top metal and MIM option B;
- records the deck's source and commit in the job's tool versions.

A deck that has been edited does not load, and the build fails. Developers re-pin the deck with
`scripts/pin-pdk-assets.py` in the source of NanoMuck.

**IHP SG13G2: missing compiled device models.** IHP's MOSFETs use PSP103, which ngspice
loads as compiled OSDI libraries. The PDK release ships the Verilog-A sources but not
the compiled libraries.

- Before simulating, NanoMuck checks that each compiled model exists and names
  OpenVAF in the error if one is missing.
- IHP's `.spiceinit` finds the models through `$PDK_ROOT` and `$PDK`, so NanoMuck
  runs ngspice with both set.

**Layouts: all rules, on every node.** Magic starts with the quick part of its design rules. The layout check now sets the full
rules, runs the foundry's own rules in KLayout after them, and compares sizes as well as wires. If Magic does not know a layer of
the drawing, the run stops and names it, because Magic would leave those shapes out.

**A drawing made of parts.** The check takes the parts of a drawing along: it looks beside the drawing first, then in the project folder. A
part in another folder of the project comes along too, when the drawing names that folder. When a part is not found, the run stops and names it. A changed part needs a new **DRC + Extract + LVS**.

**GF180MCU: drawings with PNP transistors.** Magic makes two mistakes with them, and the layout check corrects both, but only with a measurement.
Magic reports that the N-well is missing under every PNP. NanoMuck measures the wells in the GDS file at each place; such a finding does not count
only when the well covers the whole place and the foundry's rules find nothing. `drc.json` says how many these were. Magic also writes one model name
for every size. NanoMuck measures the emitter and sets the name of the kit: 10 x 10, 5 x 5, 10 x 0.42 or 5 x 0.42 um. Another size ends the run.
**RC transient** works only when all PNP transistors of the drawing have the same size; use **C transient** for the others.

**GF180MCU: a newer Magic draws it.** The runtime's Magic 8.3.623 leaves the mark of 1k poly resistors (GDS layers 62/0 and 55/0) out
of the GDS file, and it forgets typed mask hints (`MASKHINTS_…`), which MIM capacitors need for the foundry's comparison. Magic 8.3.660
has neither fault. It belongs to wafer.space's project template. To get it, open the sample **wafer.space Chip Lab** and press **Build
ASIC** once (it loads several GB); the chip build of another GF180MCU project does not bring it. From then on NanoMuck uses it for every
GF180MCU project in the Magic window, in the layout check and for the wires in **RC transient**, together with the process kit of that
template. A drawing downloads nothing: until that build, the runtime's Magic opens and a message names the two faults.

In **Design suite** leave Magic on `auto`, or write `8.3.660`. When a project asks there for another version or for a program of its own, the
Magic window and the checks take that one, and the message about the two faults stays if it is 8.3.623. The other processes do not get the newer Magic.

**Where Magic puts new parts.** Every device of Magic's **Devices** menu becomes a part, a small drawing of its own. The Magic window of NanoMuck runs in the folder of the drawing, so its parts are
saved beside it. Before, they went into the main folder of the project. Drawings from then still find their parts there. A drawing that names a part by a path from the main folder opens as before.

**Saving a drawing in Magic.** In the Magic window of NanoMuck, `writeall force` writes only the parts that you changed. It leaves out a part of
the process kit and names it, because other projects and the chip build use the kit. **File > Save** and `save` write nothing
while a part of the kit is changed or open, and name it: type `writeall force` then, or `save my_name` for a copy of that part in your project.
This was tried with Magic 8.3.623 and 8.3.660. In a Magic that you start yourself `writeall force` writes every part, rounds those that were
never shown in full, and can write into the kit: there choose **File > Save**.

**One code path per node.** Simulation, layout checks and the native tools read the node registry for models, corners, start-up
files and rule files. Adding a node means adding a profile, not another branch.

## ASAP7: learning only

ASAP7 is a **predictive** 7 nm FinFET PDK from Arizona State University and Arm, made for
teaching and research. It is open source (BSD-3-Clause), but **no foundry manufactures it**.
Timing, area and power results are model estimates, not silicon. NanoMuck marks the
node `learning`: a build is never accepted for fabrication.

ASAP7 is not distributed by ciel and is not supported by LibreLane. Its maintained open
flow is **OpenROAD-flow-scripts (ORFS)**, which keeps it in `flow/platforms/asap7`.
(ORFS's old `platforms/asap7/openlane` config turns off Magic, LVS and DRC, so NanoMuck
does not use it.)

### The ORFS learning flow

The ready-made sample *ASAP7 Counter (learning)* is no longer offered for a new project. The flow itself stays, and a project you made from the sample
still opens. For a new one, put this into the project file of your own digital project, or take the folder `examples/asap7-counter` from
the source repository:

```json
"asic": { "flow": "orfs", "pdk": "asap7", "scl": "asap7sc7p5t", "clock": { "port": "clk", "periodNs": 0.5 } }
```

**Build ASIC** then uses the ORFS adapter (`daemon/nanomuckd/adapters/orfs.py`)
instead of LibreLane, with the same job, log, cancellation and artifact handling:

- The adapter writes `config.mk` and a `constraint.sdc` in picoseconds (ASAP7's libraries
  use ps; the project's clock stays in ns), then runs the ORFS stages synth, floorplan,
  place, cts, route and finish (`runtime/linux/orfs-run.sh`).
- **Pinned ORFS.** Current ORFS `master` runs synthesis inside a newer OpenROAD and fails
  with the bundled one (`no network has been linked`). The adapter pins ORFS `a0baaef`
  (2026-02-17), whose OpenROAD is closest to LibreLane 3.0.14's (`dcf36133`). The first
  build makes a sparse checkout of the flow scripts and the ASAP7 platform under
  `/opt/siliconbench/sources/orfs` (about 220 MB, downloaded once).
- **Evidence** is the learning kind (`scope: "learning"`, shown as *Learning build
  complete (not for fabrication)*): routing DRC, setup and hold from ORFS's metrics are
  required; signoff DRC/LVS/equivalence are recorded as **not performed**; fabrication is
  always **review**.
- **A check is skipped.** ORFS's logic-equivalence check needs `kepler-formal`, which is
  not provisioned, so stages run with `LEC_CHECK=0`. The netlist is **not**
  equivalence-checked.

Result through the product path (`asap7-counter`, 0.5 ns / 2 GHz clock, about 20 s):

| Item | Result |
| --- | --- |
| Output | `6_final.gds`, `.def`, `.v`, `.odb` |
| Detailed-route DRC | 0 errors |
| Size | 84 instances (158 with fill and taps), 7.96 µm² cell area |
| Setup slack | +288.5 ps |
| Hold slack | +44.1 ps |

`scripts/asap7-orfs-feasibility.sh` still runs ORFS's own `gcd` reference design (at its
310 ps clock, setup fails by 33.1 ps with this OpenROAD; hold +29.3 ps; 0 route DRC).

Not integrated: ASAP7 analog (BSIM-CMG models would need OSDI compilation, like IHP's
PSP103), layout labs, partial runs and the step inspector for ORFS builds, and hardened
blocks on ASAP7.

## Other open nodes we track

| Node | Why it is not integrated |
| --- | --- |
| SKY130B (`sky130B`) | Installed alongside sky130A (ReRAM variant). Works with LibreLane, but no NanoMuck lab or shuttle profile uses it yet. |
| GF180MCU A/B/C | Installed with variant D (they differ in metal stack). Only D has the pinned DRC configuration. |
| FreePDK45 / Nangate45, SkyWater 90 nm (`sky90fd`) | Academic or not yet publicly fabricable through an open shuttle. Available in ORFS; the ORFS adapter could add them as further learning platforms. |

## Adding a node

This part is for developers: it changes the source of NanoMuck, not an installed app.

1. Add a `Node` profile in `daemon/nanomuckd/pdks.py`. Include the status per domain
   with an honest detail line, fabrication routes, the LibreLane pin and the analog model
   mapping.
2. If the PDK release lacks a signoff deck, pin one under `targets/pdks/<family>/`
   with `scripts/pin-pdk-assets.py`. Record its license in `NOTICE`.
3. Add a template (`examples/<node>-node/`) and run its build and simulation with real
   tools. Record the results in the evidence tables above before changing a domain to
   `verified`.
4. Add tests in `tests/daemon/test_pdks.py`.
