# Target profile: a whole chip on wafer.space GF180MCU (Run 3)

Tiny Tapeout puts your design in a tile on a shared die. **wafer.space** fabricates a whole
die for you: your own pad ring, seal ring and ID cells in a fixed slot on GlobalFoundries'
180 nm MCU process, 1,000 dies per slot. NanoMuck's `wafer-space-gf180-run3` profile
builds such a chip from wafer.space's **official project template** and checks it with
wafer.space's **official precheck**, both pinned.

| Item | Value |
| --- | --- |
| Run | wafer.space GF180MCU Run 3. Its last day for files was **2026-12-16**; that has passed. Check [wafer.space on Crowd Supply](https://www.crowdsupply.com/wafer-space/gf180mcu-run-3) for current dates and prices |
| Slots (die incl. seal ring) | `1x1` 3.93 × 5.12 mm · `0p5x1` 1.94 × 5.12 mm · `1x0p5` 3.93 × 2.53 mm · `0p5x0p5` 1.94 × 2.53 mm |
| Pinned template | `wafer-space/gf180mcu-project-template` 1.5.8 (`33194e6`, Apache-2.0) |
| Pinned precheck | `wafer-space/gf180mcu-precheck` 1.7.3 (`8d58ff7`, Apache-2.0) |
| Build environment | The template's own Nix flake: LibreLane 3.1.0.dev2 (`f18a07a`, from its `flake.lock`) with its extra packages; gf180mcuD open_pdks `f6eeac7` |
| Precheck environment | The precheck's own Nix flake: LibreLane `5fe3db1` plus `qrcode`, `pillow` and `procps`; gf180mcuD open_pdks `d658698`, the revision its Makefile installs |
| Libraries | `target.domain`: `5v` (default) `gf180mcu_fd_sc_mcu7t5v0` cells, `gf180mcu_fd_io` pads, `gf180mcu_fd_ip_sram`; `3v3` `gf180mcu_as_sc_mcu7t3v3`, `gf180mcu_ocd_io`, `gf180mcu_ocd_ip_sram` (community libraries, experimental upstream). `asic.scl` must match |
| Packaging | `target.cob: true` for chip-on-board: the precheck then also checks the ID cells and the pad mask (`--cob`) |

The pinned files live in `targets/wafer-space/run3/` with SHA-256 hashes in
`MANIFEST.json`; NanoMuck refuses to build if any changed.
`scripts/pin-wafer-space-assets.py` refreshes them for a new run.

## Why wafer.space's own environments

The template is written for a LibreLane 3.1 development revision. The runtime's LibreLane
3.0.14 rejects it (`Unknown key 'PDN_CORE_RING_CONNECT_TO_PAD_LAYERS'`). The precheck also
needs Python packages that LibreLane's shell lacks (`qrcode` for the ID cells). So
NanoMuck runs each step in the Nix environment wafer.space defines for it, from the
pinned `flake.nix` and `flake.lock`, beside the runtime's own toolchain
(`runtime/linux/ws-run.sh`). The chip builds of other projects keep the runtime's tools. Only the drawings of
GF180MCU projects use the Magic and the build PDK below as soon as they are there:
[PDKS.md](PDKS.md) says why. Who removes them gets the runtime's Magic 8.3.623 back, with its two faults:

* `/opt/siliconbench/sources/ws-flakes/<hash>`: the pinned flake files (the build's and
  the precheck's); Nix fetches the LibreLane they lock and its OpenROAD, Magic, KLayout and
  Netgen from the FOSSi cache;
* `/opt/siliconbench/pdks-ws/f6eeac7dad08` (build) and `/opt/siliconbench/pdks-ws/d658698bd8bc`
  (precheck): gf180mcu PDKs enabled with ciel.

The first build and the first precheck download all of this once (several GB).

One deviation from the pinned lock files: the template's `flake.lock` (1.5.8) records a NAR
hash for LibreLane `f18a07a` that neither GitHub's archive nor a git checkout of that commit
reproduces today (both give `sha256-2NLzNtCl…`), so Nix refuses it. `ws-run.sh` therefore
pins the `librelane` input to exactly the locked commit with `--override-input`, which
recomputes the hash from the real source. The LibreLane revision is unchanged.

## Workflow in the IDE

1. Start from a sample under **Examples**, area **Whole chips**: **wafer.space Chip Lab** (a counter, the smallest whole chip) or
   **RISC-V Microcontroller Chip** (a small computer). Or use a project of your own: search
   (Ctrl+Shift+P) for **Project settings**, open **Add another part** and **Fabrication target**, press **Configure Fabrication target** and set
   **Round** (`profile`) to `wafer-space-gf180-run3`; press **Set them** when it asks for the process. Under **Digital ASIC build** `pdk` is then
   `gf180mcuD` and `scl` is `gf180mcu_fd_sc_mcu7t5v0`. Your design is `chip_core` with the
   template's port list: `clk`, `rst_n`, and per pad group the value, enables, pulls,
   Schmitt/slew controls (see `src/chip_core.sv`). The pad counts come from the slot
   (`0p5x0p5`: 4 inputs, 38 bidirectional, 4 analog).
   To use another slot, choose it in the **wafer.space target** panel (or set `target.slot` in the
   project file: `1x1`, `0p5x1`, `1x0p5`, `0p5x0p5`). `chip_top` passes that slot's pad
   counts to `chip_core`'s parameters, so write the core for any width; only your
   testbench uses fixed numbers.
2. Search (Ctrl+Shift+P) for **wafer.space target**. The panel shows and edits the whole target: slot (die size and pad
   counts), supply domain, chip-on-board packaging, the template's example SRAMs, your own
   SRAM macros (a table plus a floorplan of the core area; a macro outside the core or
   overlapping another is refused before a build starts) and the asynchronous input pads
   (tick one pad, a range with **From** and **to**, or all pads between two clicks with Shift). Beside each input pad
   stands which signal of your `chip_core` takes its value. **Project settings** has the same lists of memories and own blocks.
   Unsaved edits are checked as you make them: the slot list marks slots your SRAM
   placements do not fit, macros that do not fit are drawn red, and **Save** stays off
   with the reason until they fit (placements are absolute coordinates, so a smaller slot
   needs new ones). A build stopped by a target setting is listed in Problems as a
   *target* problem that opens this panel.
   Before the first build the panel offers the repair for slow wires after routing, above
   **Build chip**. **Switch it on for this project** writes it into the project file. In one
   small chip 7 pins had too slow an edge without it and none with it, and both builds took
   about 53 minutes. Your chip can come out differently.
   Once there is a build, its result stands at the top, before the settings: acceptance and
   freshness, the official precheck, every check that did not pass, and **setup and hold slack
   at all nine corners** (the template requires setup only at the typical corners; the others
   are shown and marked), then the GDS to submit once it exists. After the last day of the
   round it says that the round is closed, and to keep the file for the next one.
3. Search (Ctrl+Shift+P) for **Simulate RTL**. It runs the Verilator testbench.
4. Search (Ctrl+Shift+P) for **Build ASIC**. NanoMuck stages the template (`chip_top.sv`, pad ring
   configuration, power grid, SDC, ID/logo cells) and merges its slot, macro and main
   configuration exactly as its Makefile passes them, with your `chip_core` sources and
   clock period. Then it runs the template's LibreLane Chip flow (pad ring, core ring, seal
   ring, fill, density, Magic and KLayout DRC, LVS) and the official precheck.
5. The build checklist must pass: the usual fail-closed checks (see
   [RTL_TO_GDS.md](RTL_TO_GDS.md#build-acceptance-fail-closed)) plus:

   | Check | Requirement |
   | --- | --- |
   | Slot size | `DIE_AREA` equals the slot's die (seal ring included) |
   | **Official precheck** | wafer.space's `precheck.py` on the final GDS: one top cell `chip_top`, origin (0, 0), 1 nm grid, nothing above Metal5, slot dimensions, density, no zero-area polygons, KLayout antenna, Magic DRC and KLayout DRC; with `cob`, also the ID cells and the slot's pad mask. It stops at the first failure |

6. The **Chip project guide** marks the submission stage done only when the latest build of
   the *current* files and settings was accepted and passed the precheck. It names the
   GDS to submit. Submitting (and paying for the slot) happens with wafer.space; NanoMuck
   never submits.

The **Runtime Setup** panel (and a notice when the IDE connects) flags an older managed
runtime that lacks two settings large builds need: systemd's `DefaultOOMPolicy=continue`
(otherwise one tool killed for lack of memory makes systemd stop every WSL session, builds
included, until the distribution restarts) and the 8 GB swap file at every start (systemd
ignores fstab swap under WSL). **Repair / verify**, or **Repair (re-run setup)** while the panel says
*Installed, not verified*, reruns the setup, which adds both.

## What NanoMuck changes, and why

The template is used as published, with these documented exceptions:

| Change | Why |
| --- | --- |
| The template's YAML files are merged into one `config.json` and their `dir::` paths point at the staged copy | LibreLane resolves every `dir::` path against one design directory; the merge order is the Makefile's |
| Without `target.sram`, the two example SRAM macros are left out and the power grid uses `pdn_cfg_nosram.tcl`: the template's `pdn_cfg.tcl` without its final block | That block always defines an SRAM grid for `i_chip_core.sram_0`, which fails for a core without SRAMs. Set `"sram": true` to keep the template's two `gf180mcu_fd_ip_sram` macros, instantiated as `sram_0` and `sram_1` like the template's example |
| `target.srams` places your own `gf180mcu_fd_ip_sram__sram512x8m8wm1` instances: each entry gives the instance path inside `chip_core` (for example `u_ram.b0_0`), its location in µm and its orientation (`N`, `S`, `E` or `W`). NanoMuck adds them to `MACROS` as `i_chip_core.<instance>`, connects their `VDD`/`VSS` in `PDN_MACRO_CONNECTIONS`, and writes `pdn_cfg_srams.tcl`: `pdn_cfg_nosram.tcl` plus one macro grid per instance with the template's own strap geometry for that orientation. `sram` and `srams` cannot be combined | The template's SRAM grid is written for its two example instances only. A real design names its own memories; the RISC-V tutorial (`examples/riscv-ooo`) uses 16 |
| `target.asyncInputs` lists input pads that are asynchronous to the clock (`rst_n_PAD`, `input_PAD[n]`, `bidir_PAD[n]`); for exactly those ports NanoMuck appends `set_false_path -hold -from [get_ports {…}]` to the staged `chip_top.sdc`. Setup stays timed, and nothing is added unless the project declares it | The template's SDC times every input pad against the clock with a minimum input delay of 0. On a large core the clock tree adds several ns of latency (≈5 ns for 13,600 flops in the RISC-V tutorial), so a pad feeding a flop directly fails hold by that much, and hold repair cannot add that delay without the excluded delay cells. A reset, a button or a UART line changes whenever it likes and passes through a synchroniser, so a hold check against the clock describes nothing real for it. Declare only inputs that really are synchronised in your core |
| The library's delay cells are excluded from place-and-route (`EXTRA_EXCLUDED_CELLS`: `gf180mcu_fd_sc_mcu7t5v0__dly*`, or `gf180mcu_as_sc_mcu7t3v3__dlybuff_*`) | OpenROAD's design repair (fanout, long wires) took them for ordinary buffers: on the Chip Lab it inserted 2,900, and setup failed at the slow corner by 1.04 ns. Excluded, repair uses buffers; setup is met at all nine corners (+3.99 ns at ss/125 °C) and hold repair needs one buffer. Synthesis never uses delay cells |
| KLayout DRC, antenna and density run with at most 2 workers instead of `max`; post-route STA runs at most 3 corners at once (`STA_THREADS`) instead of one per hardware thread | Resource settings, not rules. With 24 workers KLayout DRC exceeded the managed runtime's memory and the kernel stopped it, and on the 1x1 RISC-V tutorial four workers (about 1.8 GB each) left it swapping for hours; on the RISC-V tutorial nine parallel OpenSTA processes (about 0.8 GB each) did the same. Same decks, variant, corners and reports |
| The timing-constraint check exempts, by name, the pads the template's `chip_top.sdc` leaves untimed: `analog_PAD[*]` (analog), `clk_PAD` (the clock is created on the pad cell output `clk_pad/Y`), and the output side of input-only pads (`input_PAD[*]`, `rst_n_PAD`, declared `inout`); and unused bidirectional pads, but only those whose output enable the build's final netlist ties low with a tie cell (or `1'b0`), or whose output enable and data it both ties to a fixed level | OpenSTA's `check_setup` lists them although there is no digital path to time. A bidirectional pad is never exempt by name: an unused one is exempt only when the netlist proves that it can never drive (the RISC-V tutorial leaves 30 such pads) or that it holds one level for good. A pad that is switched on and has live data, or the other way round, still counts. Set `bidir_oe` to 0 for a pad without a job: then it does not drive your board. Each exemption and its reason is shown in the checklist; any other unconstrained port or pin still fails the build. A finished build can be re-checked against a corrected rule from its own reports (**Check again** in the red box of the ASIC flow panel; nothing is rerun, and the job log records it) |

**Load at the pads.** LibreLane puts one general limit for the cells of the core on every net (0.2 pF). A bond pad is always above it, because the pad cell
alone has about 3.5 pF. NanoMuck compares the pins of the pad ring with the limit of the pad library instead: 50 pF at the pad of `bi_24t`, 0.5 pF at the
core side of each pad cell. Input pads are driven from outside, so they have no such limit. If all of them keep it and no net of the core is above its own
limit, **Max capacitance** passes, and the text says how much the largest pad has. The load of your board is not in these numbers. The limits were read from
the Liberty files of `gf180mcu_fd_io` in the process files that the target builds with. For the 3.3 V domain, whose pad library is another one, nothing is
assumed and the check stays at *review*.

## Reference result

On 2026-10-09 the wafer.space Chip Lab (38-bit counter core, quarter slot `0p5x0p5`,
40 ns clock, no SRAM, `cob: true`) ran through NanoMuck's normal job path with real
tools:

* the Verilator testbench passed;
* the build took about 15 minutes (LibreLane 3.1.0.dev2 Chip flow: pad ring with 56 pads,
  core ring, seal ring, filler, density) and produced a 1.94 × 2.53 mm `chip_top.gds`
  (60 MB), the slot size exactly;
* **0 findings** in routing DRC, Magic DRC, KLayout DRC, XOR, LVS, illegal overlaps,
  antenna, power-grid connectivity and max slew; static IR drop 0.04 mV of 5 V;
* **timing met at all nine corners**: worst setup +3.99 ns (ss, 125 °C, 4.5 V), +16.4 ns
  typical; worst hold +0.45 ns (ff, −40 °C); the timing constraints are complete for every
  digital path (with the documented pad exemptions);
* **wafer.space's official precheck passed with the chip-on-board checks**: all 17 steps
  ran (including the pad-mask check) and all checks are clear, in about 23 minutes on
  open_pdks `d658698`.

*Review* item of that build, not blocking: **capacitance** on one core buffer (0.23 pF) and on the bond
pads, which drive the off-chip load. Since 0.5.0-rc.4 the sample leaves more reserve for the core
(`DESIGN_REPAIR_MAX_CAP_PCT` 35), and the pads are judged by their own library, as described above.

Before the delay-cell exclusion (same design, same day): setup −1.04 ns at the slow corner,
2,381 delay cells left in the netlist, slew on 13 core pins. The failing paths ran from the
input pads through chains of delay cells that design repair had inserted as buffers.

## Limits

* The pad ring is the template's: keep its pad count and power pads for the default bonding
  and breakout board.
* The 3.3 V domain is wired as the template defines it but has not been built end to end
  with NanoMuck yet; the 5 V domain is the verified one.
* wafer.space reviews every submission; the local precheck is a pre-flight with the same
  code, not their acceptance.
* No POR circuit is added; the template provides none either. Supply the reset from the
  board (`rst_n` pad).
